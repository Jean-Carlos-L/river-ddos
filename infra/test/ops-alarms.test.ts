import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RiverDdosStack } from '../lib/river-ddos-stack';

const DIST_DIR = path.join(__dirname, '..', '..', 'apps', 'web', 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

/** Sintetiza el stack sin empaquetar las Lambdas (esbuild). */
function synth(context: Record<string, unknown> = {}): Template {
  // panel-stack.test.ts renombra index.html por instantes y Vitest ejecuta los
  // archivos en paralelo: se reintenta si el build desaparece momentáneamente.
  for (let attempt = 0; ; attempt++) {
    try {
      return synthOnce(context);
    } catch (error) {
      if (attempt >= 40 || !String(error).includes('npm run build:web')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function synthOnce(context: Record<string, unknown>): Template {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [], ...context } });
  const stack = new RiverDdosStack(app, 'TestStack', {
    env: { account: '123456789012', region: 'us-east-1' },
  });
  return Template.fromStack(stack);
}

let template: Template;
let createdIndex = false;
let createdDist = false;

beforeAll(() => {
  if (!fs.existsSync(INDEX_HTML)) {
    if (!fs.existsSync(DIST_DIR)) {
      fs.mkdirSync(DIST_DIR, { recursive: true });
      createdDist = true;
    }
    fs.writeFileSync(INDEX_HTML, '<!doctype html><title>test</title>');
    createdIndex = true;
  }
  template = synth();
});

afterAll(() => {
  if (createdIndex) fs.rmSync(INDEX_HTML, { force: true });
  if (createdDist) fs.rmSync(DIST_DIR, { recursive: true, force: true });
});

type Alarm = Record<string, any>;
const alarms = (t: Template = template): Alarm[] =>
  Object.values(t.findResources('AWS::CloudWatch::Alarm')).map((r) => r.Properties);
const byName = (name: string, t: Template = template): Alarm => {
  const found = alarms(t).find((a) => a.AlarmName === name);
  expect(found, `alarma ${name}`).toBeDefined();
  return found as Alarm;
};
const topicLogicalId = (): string => Object.keys(template.findResources('AWS::SNS::Topic'))[0] as string;

describe('Tópico de alertas operativas (11.1, 11.2)', () => {
  it('existe un único tópico con cifrado KMS y solo TLS', () => {
    template.resourceCountIs('AWS::SNS::Topic', 1);
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'river-ddos-operational-alerts',
      KmsMasterKeyId: Match.anyValue(),
    });
    template.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      },
    });
  });

  it('la clave KMS permite a CloudWatch publicar en el tópico cifrado', () => {
    template.hasResourceProperties('AWS::KMS::Key', {
      EnableKeyRotation: true,
      KeyPolicy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'cloudwatch.amazonaws.com' },
            Action: ['kms:Decrypt', 'kms:GenerateDataKey*'],
          }),
        ]),
      },
    });
  });

  it('sin alertEmail no crea suscripciones', () => {
    template.resourceCountIs('AWS::SNS::Subscription', 0);
  });

  it('con alertEmail suscribe ese correo al tópico', () => {
    const t = synth({ alertEmail: 'ops@example.com' });
    t.resourceCountIs('AWS::SNS::Subscription', 1);
    t.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
      TopicArn: Match.anyValue(),
    });
  });

  it('un alertEmail vacío o que no es texto no crea suscripciones', () => {
    synth({ alertEmail: '   ' }).resourceCountIs('AWS::SNS::Subscription', 0);
    synth({ alertEmail: 42 }).resourceCountIs('AWS::SNS::Subscription', 0);
  });
});

describe('Alarmas (11.3 a 11.7)', () => {
  it('cada alarma notifica al tópico de alertas operativas', () => {
    const list = alarms();
    // 2 DLQ + 5 Lambdas + NotificationFailed + antigüedad del outbox
    expect(list).toHaveLength(9);
    for (const a of list) {
      expect(JSON.stringify(a.AlarmActions)).toContain(topicLogicalId());
    }
  });

  it('las DLQ alarman con al menos un mensaje en 1 período', () => {
    for (const name of ['river-ddos-EvaluationDlq-messages', 'river-ddos-NotifyDlq-messages']) {
      expect(byName(name)).toMatchObject({
        MetricName: 'ApproximateNumberOfMessagesVisible',
        Namespace: 'AWS/SQS',
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 1,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
      });
    }
  });

  it('cada Lambda alarma con errores en 2 de 2 períodos de 5 minutos', () => {
    for (const fn of ['Ingest', 'Evaluate', 'Notify', 'TelegramBot', 'Api']) {
      expect(byName(`river-ddos-${fn}-errors`)).toMatchObject({
        MetricName: 'Errors',
        Namespace: 'AWS/Lambda',
        Period: 300,
        Statistic: 'Sum',
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 1,
        EvaluationPeriods: 2,
        DatapointsToAlarm: 2,
      });
    }
  });

  it('NotificationFailed alarma con más de cero en un período de 5 minutos', () => {
    const a = byName('river-ddos-notification-failed');
    expect(a).toMatchObject({
      ComparisonOperator: 'GreaterThanThreshold',
      Threshold: 0,
      EvaluationPeriods: 1,
      DatapointsToAlarm: 1,
    });
    const metrics = a.Metrics as Array<Record<string, any>>;
    const names = metrics
      .map((m) => m.MetricStat?.Metric?.MetricName)
      .filter((n): n is string => typeof n === 'string');
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(n).toBe('NotificationFailed');
    for (const m of metrics.filter((x) => x.MetricStat)) expect(m.MetricStat.Period).toBe(300);
  });

  it('la alarma de antigüedad del outbox notifica al tópico', () => {
    const a = byName('river-ddos-outbox-oldest-pending-age');
    expect(a.MetricName).toBe('OutboxOldestPendingAgeMs');
    expect(JSON.stringify(a.AlarmActions)).toContain(topicLogicalId());
  });

  it('todas las alarmas tratan los datos faltantes como notBreaching', () => {
    for (const a of alarms()) {
      expect(a.TreatMissingData, String(a.AlarmName)).toBe('notBreaching');
    }
  });
});

describe('Tablero de CloudWatch (11.8)', () => {
  const body = (): string => {
    const [dash] = Object.values(template.findResources('AWS::CloudWatch::Dashboard'));
    return JSON.stringify(dash?.Properties.DashboardBody);
  };

  it('existe un tablero llamado river-ddos-operations', () => {
    template.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
    template.hasResourceProperties('AWS::CloudWatch::Dashboard', {
      DashboardName: 'river-ddos-operations',
    });
  });

  it('muestra profundidad de colas, errores de Lambdas y StateChanged', () => {
    const text = body();
    expect(text).toContain('ApproximateNumberOfMessagesVisible');
    expect(text).toMatch(/AWS\/Lambda\\*",\\*"Errors/);
    expect(text).toContain('StateChanged');
  });

  it('separa StateChanged real (ideam) de simulación', () => {
    const text = body();
    expect(text).toMatch(/source=\\+"ideam\\+"/);
    expect(text).toMatch(/source=\\+"simulation\\+"/);
  });
});

describe('Sin identificadores de chat ni tokens (11.9)', () => {
  it('descripciones y nombres de alarmas, tópico y tablero no contienen datos sensibles', () => {
    const texts: string[] = [];
    for (const a of alarms()) texts.push(String(a.AlarmName ?? ''), String(a.AlarmDescription ?? ''));
    for (const topic of Object.values(template.findResources('AWS::SNS::Topic'))) {
      texts.push(String(topic.Properties.TopicName ?? ''), String(topic.Properties.DisplayName ?? ''));
    }
    const joined = texts.join('\n');
    expect(joined.length).toBeGreaterThan(0);
    expect(joined).not.toMatch(/chat[_\s-]?id/i);
    expect(joined).not.toMatch(/token/i);
    expect(joined).not.toMatch(/\b\d{8,}:[A-Za-z0-9_-]{30,}\b/);
    expect(joined).not.toMatch(/\bsecret/i);
  });

  it('las alarmas no usan dimensiones de chat ni suscriptor', () => {
    const json = JSON.stringify(alarms());
    expect(json).not.toMatch(/chatId/i);
    expect(json).not.toMatch(/subscriber/i);
  });
});

describe('Distribución sin minimumProtocolVersion', () => {
  it('no declara ViewerCertificate (certificado por defecto de CloudFront)', () => {
    const dist = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0];
    expect(dist?.Properties.DistributionConfig.ViewerCertificate).toBeUndefined();
  });
});
