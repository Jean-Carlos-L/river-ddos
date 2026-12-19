import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RiverDdosStack } from '../lib/river-ddos-stack';

const DIST_DIR = path.join(__dirname, '..', '..', 'apps', 'web', 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

/**
 * Sintetiza el stack sin empaquetar las Lambdas (esbuild) para que la prueba sea rápida.
 * El stack exige `apps/web/dist/index.html`: si falta, se crea y se elimina al terminar.
 */
function synth(context: Record<string, unknown> = {}): Template {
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

describe('Bucket del panel (7.1)', () => {
  it('es privado, cifrado, solo TLS y se conserva al destruir el stack', () => {
    const buckets = template.findResources('AWS::S3::Bucket');
    const [bucket] = Object.values(buckets);
    expect(Object.keys(buckets)).toHaveLength(1);
    expect(bucket?.DeletionPolicy).toBe('Retain');
    expect(bucket?.Properties.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(bucket?.Properties.BucketEncryption).toBeDefined();
  });

  it('niega el tráfico sin TLS y solo lee CloudFront por OAC', () => {
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
          Match.objectLike({
            Effect: 'Allow',
            Action: 's3:GetObject',
            Principal: { Service: 'cloudfront.amazonaws.com' },
            Condition: { StringEquals: { 'AWS:SourceArn': Match.anyValue() } },
          }),
        ]),
      },
    });
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
  });
});

describe('Distribución (7.1 a 7.5, 7.9, 7.10)', () => {
  it('redirige a HTTPS, usa index.html como raíz, y OAC', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
          ResponseHeadersPolicyId: Match.anyValue(),
        }),
        Origins: Match.arrayWith([
          Match.objectLike({ OriginAccessControlId: Match.anyValue() }),
        ]),
      }),
    });
  });

  it('responde 403 y 404 con index.html y código 200', () => {
    const dist = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0];
    const responses = dist?.Properties.DistributionConfig.CustomErrorResponses as Array<
      Record<string, unknown>
    >;
    expect(responses).toHaveLength(2);
    for (const code of [403, 404]) {
      expect(responses).toContainEqual(
        expect.objectContaining({
          ErrorCode: code,
          ResponseCode: 200,
          ResponsePagePath: '/index.html',
        }),
      );
    }
  });
});

describe('Encabezados de seguridad (7.3, 7.4, 7.5, 7.6)', () => {
  it('define HSTS, nosniff, Referrer-Policy y CSP', () => {
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          StrictTransportSecurity: Match.objectLike({
            AccessControlMaxAgeSec: 365 * 24 * 60 * 60,
            IncludeSubdomains: true,
            Override: true,
          }),
          ContentTypeOptions: { Override: true },
          ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
          ContentSecurityPolicy: Match.objectLike({ Override: true }),
        }),
      }),
    });
  });

  it('la CSP restringe orígenes y usa el comodín de execute-api sin referenciar la API', () => {
    const policy = Object.values(
      template.findResources('AWS::CloudFront::ResponseHeadersPolicy'),
    )[0];
    const csp: unknown =
      policy?.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy
        .ContentSecurityPolicy;
    expect(typeof csp).toBe('string');
    const text = csp as string;
    expect(text).toContain("default-src 'none'");
    expect(text).toContain("script-src 'self'");
    expect(text).toContain("frame-ancestors 'none'");
    expect(text).toContain('https://*.execute-api.us-east-1.amazonaws.com');
    expect(text).toContain('https://*.tile.openstreetmap.org');
    expect(text).not.toContain("'unsafe-eval'");
  });
});

describe('CORS de la API (1.9, 1.10, 7.7)', () => {
  it('permite solo el origen de la Distribución y localhost:5173', () => {
    const api = Object.values(template.findResources('AWS::ApiGatewayV2::Api'))[0];
    const cors = api?.Properties.CorsConfiguration as {
      AllowOrigins: unknown[];
      AllowMethods: string[];
    };
    expect(cors.AllowOrigins).toHaveLength(2);
    expect(cors.AllowOrigins).toContain('http://localhost:5173');
    expect(JSON.stringify(cors.AllowOrigins)).toContain('PanelDistribution');
    expect(cors.AllowOrigins).not.toContain('*');
    expect(cors.AllowMethods).toEqual(expect.arrayContaining(['GET', 'POST', 'OPTIONS']));
  });
});

describe('Throttling y rutas (1.9, 1.10, 7.8)', () => {
  it('declara las tres rutas', () => {
    for (const routeKey of ['POST /simulate', 'GET /stations', 'GET /stations/{stationId}/readings']) {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: routeKey });
    }
  });

  it('aplica límites por ruta, con /simulate más estricto que el historial', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
      RouteSettings: {
        'POST /simulate': { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5 },
        'GET /stations': { ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 },
        'GET /stations/{stationId}/readings': { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 20 },
      },
    });
  });
});

describe('Salidas (7.7, 7.8)', () => {
  it('exporta PanelUrl, PanelBucketName, DistributionId y ApiUrl', () => {
    const outputs = template.toJSON().Outputs as Record<string, unknown>;
    for (const name of ['PanelUrl', 'PanelBucketName', 'DistributionId', 'ApiUrl']) {
      expect(outputs).toHaveProperty(name);
    }
    template.hasOutput('PanelUrl', { Value: Match.objectLike({ 'Fn::Join': Match.anyValue() }) });
    template.hasOutput('PanelBucketName', { Value: { Ref: Match.stringLikeRegexp('^PanelBucket') } });
    template.hasOutput('DistributionId', { Value: { Ref: Match.stringLikeRegexp('^PanelDistribution') } });
  });
});

describe('Publicación del panel (8.1, 8.2, 8.4, 8.6)', () => {
  const deployments = (): Array<Record<string, any>> =>
    Object.values(template.findResources('Custom::CDKBucketDeployment')).map((r) => r.Properties);

  it('crea tres despliegues (assets, raíz y config) con invalidación de /*', () => {
    const list = deployments();
    expect(list).toHaveLength(3);
    for (const d of list) {
      expect(d.DistributionPaths).toEqual(['/*']);
      expect(d.DistributionId).toBeDefined();
    }
  });

  it('assets/* es inmutable por un año y el resto cachea 60 s', () => {
    const list = deployments();
    const assets = list.find((d) => JSON.stringify(d.IncludeFilters ?? d.Include ?? '').includes('assets/*'));
    expect(assets?.SystemMetadata?.['cache-control']).toBe('public, max-age=31536000, immutable');
    const others = list.filter((d) => d !== assets);
    expect(others).toHaveLength(2);
    for (const d of others) {
      expect(d.SystemMetadata?.['cache-control']).toBe('public, max-age=60');
    }
  });

  it('falla con la instrucción npm run build:web si falta el build', () => {
    const backup = `${INDEX_HTML}.bak`;
    fs.renameSync(INDEX_HTML, backup);
    try {
      expect(() => synth()).toThrow('npm run build:web');
    } finally {
      fs.renameSync(backup, INDEX_HTML);
    }
  });
});

describe('SIMULATE_ENABLED (14.2)', () => {
  const simulateValue = (t: Template): unknown => {
    const fn = Object.values(t.findResources('AWS::Lambda::Function')).find(
      (r) => r.Properties.FunctionName === 'river-ddos-api',
    );
    return fn?.Properties.Environment.Variables.SIMULATE_ENABLED;
  };

  it('vale "false" por defecto', () => {
    expect(simulateValue(template)).toBe('false');
  });

  it('vale "true" con el contexto simulateEnabled=true', () => {
    expect(simulateValue(synth({ simulateEnabled: true }))).toBe('true');
    expect(simulateValue(synth({ simulateEnabled: 'true' }))).toBe('true');
  });

  it('cualquier otro valor del contexto deja "false"', () => {
    expect(simulateValue(synth({ simulateEnabled: 'yes' }))).toBe('false');
  });
});

describe('Sin políticas inline amplias', () => {
  const statements = (): Array<{ Effect?: string; Action?: unknown; Resource?: unknown; policy: string }> => {
    const out: Array<{ Effect?: string; Action?: unknown; Resource?: unknown; policy: string }> = [];
    for (const type of ['AWS::IAM::Policy', 'AWS::IAM::ManagedPolicy', 'AWS::IAM::Role']) {
      for (const [id, res] of Object.entries(template.findResources(type))) {
        const docs: unknown[] = [res.Properties.PolicyDocument];
        for (const p of (res.Properties.Policies ?? []) as Array<{ PolicyDocument: unknown }>) {
          docs.push(p.PolicyDocument);
        }
        for (const doc of docs) {
          const stmts = (doc as { Statement?: unknown[] } | undefined)?.Statement ?? [];
          for (const s of stmts) out.push({ ...(s as object), policy: id });
        }
      }
    }
    return out;
  };

  it('ninguna sentencia Allow usa acción "*" o "servicio:*"', () => {
    const wide = statements().filter(
      (s) =>
        s.Effect === 'Allow' &&
        [s.Action].flat().some((a) => typeof a === 'string' && (a === '*' || a.endsWith(':*'))),
    );
    expect(wide).toEqual([]);
  });

  it('ninguna sentencia Allow usa Resource "*" salvo la invalidación de CloudFront', () => {
    const wide = statements().filter(
      (s) =>
        s.Effect === 'Allow' &&
        [s.Resource].flat().includes('*') &&
        ![s.Action].flat().every((a) => typeof a === 'string' && a.startsWith('cloudfront:')) &&
        // Trazas X-Ray: sin recurso específico por diseño del servicio.
        ![s.Action].flat().every((a) => typeof a === 'string' && a.startsWith('xray:')),
    );
    expect(wide).toEqual([]);
  });

  it('las Lambdas no tienen políticas administradas amplias', () => {
    const json = JSON.stringify(template.findResources('AWS::IAM::Role'));
    expect(json).not.toContain('AdministratorAccess');
    expect(json).not.toContain('PowerUserAccess');
  });
});
