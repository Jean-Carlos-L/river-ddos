import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import { STATIONS, resolveRecipientMunicipios } from '../../packages/domain/src/stations';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as fs from 'node:fs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import { TABLE_SCHEMA } from './table-schema.js';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as path from 'node:path';
import type { Construct } from 'constructs';

/**
 * Stack único de RiverDDoS. Las tareas 9.2 a 9.6 añaden aquí colas, bus,
 * Lambdas y parámetros SSM.
 */
/** Timeout previsto de las Lambdas consumidoras `evaluate` y `notify` (tarea 9.4). */
export const CONSUMER_LAMBDA_TIMEOUT = cdk.Duration.seconds(30);
/** Visibility timeout de las colas: ≥ 6× el timeout de la Lambda consumidora. */
const QUEUE_VISIBILITY_TIMEOUT = cdk.Duration.seconds(CONSUMER_LAMBDA_TIMEOUT.toSeconds() * 6);
const MAX_RECEIVE_COUNT = 3;
/** Período de las alarmas operativas. */
const ALARM_PERIOD = cdk.Duration.minutes(5);
const REPO_ROOT = path.join(__dirname, '..', '..');
/** Build del panel (`npm run build:web`). */
const PANEL_DIST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');
/** Nombre del bus propio; debe coincidir con EVENT_BUS_NAME que lee `evaluate`. */
const EVENT_BUS_NAME = 'river-ddos';
/** Ruta de los fixtures dentro del paquete de `ingest` (ver afterBundling). */
const FIXTURES_DIR_IN_LAMBDA = '/var/task/fixtures';
/** Parámetros SecureString (los valores se crean fuera del repo). `notify` lee el token por este nombre. */
const TELEGRAM_BOT_TOKEN_PARAM = '/river-ddos/telegram-bot-token';
const WEBHOOK_SECRET_PARAM = '/river-ddos/webhook-secret';
/** Límite de `/simulate`: dispara alertas reales a suscriptores de Telegram. */
const DEFAULT_SIMULATE_RATE_LIMIT = 2;
const DEFAULT_SIMULATE_BURST_LIMIT = 5;
/** Límite más holgado para lecturas del panel (`GET /stations`). */
const STATIONS_RATE_LIMIT = 20;
const STATIONS_BURST_LIMIT = 40;
/** Límite propio para el historial (`GET /stations/{stationId}/readings`). */
const READINGS_RATE_LIMIT = 10;
const READINGS_BURST_LIMIT = 20;
/** Origen de desarrollo permitido por CORS junto con el de la Distribución. */
const DEV_ORIGIN = 'http://localhost:5173';
/** Techo del stage para cualquier otra ruta (por defecto, ninguna más existe). */
const STAGE_RATE_LIMIT = 20;
const STAGE_BURST_LIMIT = 40;

/** Frecuencia del relay de outbox (respaldo periódico de `evaluate`). */
const OUTBOX_RELAY_RATE = cdk.Duration.minutes(5);
/** Antigüedad por defecto (ms) del evento pendiente más viejo que dispara la alarma: 15 min. */
const DEFAULT_OUTBOX_MAX_AGE_MS = 15 * 60 * 1000;
/** Mosaicos del mapa base (Leaflet) permitidos por la CSP del panel. */
const MAP_TILES_ORIGIN = 'https://*.tile.openstreetmap.org';
/** HSTS: 1 año. */
const HSTS_MAX_AGE = cdk.Duration.days(365);

export interface RiverDdosStackProps extends cdk.StackProps {
  /** Peticiones por segundo permitidas en `POST /simulate` (por defecto 2). */
  readonly simulateRateLimit?: number;
  /** Ráfaga máxima permitida en `POST /simulate` (por defecto 5). */
  readonly simulateBurstLimit?: number;
  /** Umbral en ms de `OutboxOldestPendingAgeMs` para la alarma (por defecto 900000 = 15 min). */
  readonly outboxMaxAgeMs?: number;
}

export class RiverDdosStack extends cdk.Stack {
  public readonly table: dynamodb.Table;
  public readonly evaluationQueue: sqs.Queue;
  public readonly evaluationDlq: sqs.Queue;
  public readonly notifyQueue: sqs.Queue;
  public readonly notifyDlq: sqs.Queue;
  public readonly eventBus: events.EventBus;
  public readonly ingestFn: nodejs.NodejsFunction;
  public readonly evaluateFn: nodejs.NodejsFunction;
  /** La tarea 9.5 le concede lectura del parámetro SSM con el token del bot. */
  public readonly notifyFn: nodejs.NodejsFunction;
  public readonly telegramBotFn: nodejs.NodejsFunction;
  public readonly apiFn: nodejs.NodejsFunction;
  public readonly telegramBotUrl: lambda.FunctionUrl;
  /** Se crea en `scheduleIngest`, invocado desde el constructor. */
  public readonly httpApi: apigwv2.HttpApi;
  public readonly httpApiStage: apigwv2.HttpStage;
  public readonly panelBucket: s3.Bucket;
  public readonly panelDistribution: cloudfront.Distribution;
  public ingestSchedule?: scheduler.Schedule;
  public outboxRelaySchedule!: scheduler.Schedule;
  public outboxAgeAlarm!: cloudwatch.Alarm;
  /** Tópico de Alertas Operativas: recibe las alarmas de CloudWatch (tarea 8.2). */
  public readonly alertTopic: sns.Topic;

  constructor(scope: Construct, id: string, props?: RiverDdosStackProps) {
    super(scope, id, props);
    const simulateRateLimit = props?.simulateRateLimit ?? DEFAULT_SIMULATE_RATE_LIMIT;
    const simulateBurstLimit = props?.simulateBurstLimit ?? DEFAULT_SIMULATE_BURST_LIMIT;

    // Tabla única: estado de estaciones (real y simulación en particionado
    // separado), suscriptores y deduplicación de eventos (TTL 24 h).
    this.table = new dynamodb.Table(this, 'Table', {
      tableName: TABLE_SCHEMA.tableName,
      partitionKey: { name: TABLE_SCHEMA.partitionKey, type: dynamodb.AttributeType.STRING },
      sortKey: { name: TABLE_SCHEMA.sortKey, type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: TABLE_SCHEMA.ttlAttribute,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // Contiene suscriptores: no se borra al destruir el stack.
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // Colas SQS con DLQ. Cifrado SQS-managed, solo TLS, entrega al menos una vez
    // (los consumidores deben ser idempotentes).
    const createQueuePair = (
      name: string,
    ): { queue: sqs.Queue; dlq: sqs.Queue } => {
      const dlq = new sqs.Queue(this, `${name}Dlq`, {
        queueName: `river-ddos-${name}-dlq`,
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
        retentionPeriod: cdk.Duration.days(14),
        visibilityTimeout: QUEUE_VISIBILITY_TIMEOUT,
      });
      const queue = new sqs.Queue(this, `${name}Queue`, {
        queueName: `river-ddos-${name}-queue`,
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        enforceSSL: true,
        visibilityTimeout: QUEUE_VISIBILITY_TIMEOUT,
        retentionPeriod: cdk.Duration.days(4),
        deadLetterQueue: { queue: dlq, maxReceiveCount: MAX_RECEIVE_COUNT },
      });
      return { queue, dlq };
    };

    const evaluation = createQueuePair('evaluation');
    this.evaluationQueue = evaluation.queue;
    this.evaluationDlq = evaluation.dlq;

    const notify = createQueuePair('notify');
    this.notifyQueue = notify.queue;
    this.notifyDlq = notify.dlq;

    // Tópico de Alertas Operativas. La clave gestionada `alias/aws/sns` no
    // permite publicar a CloudWatch Alarms, por eso se usa una clave propia
    // con permiso para `cloudwatch.amazonaws.com`.
    const alertTopicKey = new kms.Key(this, 'AlertTopicKey', {
      description: 'Cifrado en reposo del tópico de alertas operativas de RiverDDOS',
      enableKeyRotation: true,
    });
    alertTopicKey.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchAlarms',
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
        resources: ['*'],
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    );
    this.alertTopic = new sns.Topic(this, 'OperationalAlertsTopic', {
      topicName: 'river-ddos-operational-alerts',
      displayName: 'RiverDDOS: alertas operativas',
      masterKey: alertTopicKey,
      enforceSSL: true,
    });
    const alertEmail: unknown = this.node.tryGetContext('alertEmail');
    if (typeof alertEmail === 'string' && alertEmail.trim() !== '') {
      this.alertTopic.addSubscription(new subscriptions.EmailSubscription(alertEmail.trim()));
    }

    // Bus propio. `evaluate` publica con Source 'river-ddos' y DetailType
    // 'StationStateChanged' (services/src/evaluate/handler.ts).
    this.eventBus = new events.EventBus(this, 'Bus', { eventBusName: EVENT_BUS_NAME });

    // El target SqsQueue agrega a la notify-queue la política que permite
    // a events.amazonaws.com enviar mensajes.
    new events.Rule(this, 'StationStateChangedRule', {
      ruleName: 'river-ddos-station-state-changed',
      eventBus: this.eventBus,
      eventPattern: {
        source: ['river-ddos'],
        detailType: ['StationStateChanged'],
      },
      targets: [new targets.SqsQueue(this.notifyQueue)],
    });

    // Lambdas. Todas con Node.js 24 y X-Ray activo; esbuild empaqueta en ESM.
    const createFunction = (
      name: string,
      opts: {
        timeout?: cdk.Duration;
        environment?: Record<string, string>;
        bundling?: nodejs.BundlingOptions;
      } = {},
    ): nodejs.NodejsFunction =>
      new nodejs.NodejsFunction(this, `${name}Fn`, {
        functionName: `river-ddos-${name}`,
        entry: path.join(REPO_ROOT, 'services', 'src', name, 'handler.ts'),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_24_X,
        tracing: lambda.Tracing.ACTIVE,
        projectRoot: REPO_ROOT,
        depsLockFilePath: path.join(REPO_ROOT, 'package-lock.json'),
        ...(opts.timeout ? { timeout: opts.timeout } : {}),
        ...(opts.environment ? { environment: opts.environment } : {}),
        bundling: {
          format: nodejs.OutputFormat.ESM,
          target: 'node24',
          minify: true,
          sourceMap: true,
          // Empaqueta también el SDK v3: versión fija y sin depender del runtime.
          externalModules: [],
          // Dependencias CJS (p. ej. X-Ray SDK) necesitan `require` en salida ESM.
          banner:
            "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
          ...opts.bundling,
        },
      });

    this.ingestFn = createFunction('ingest', {
      timeout: cdk.Duration.seconds(60),
      environment: {
        EVALUATION_QUEUE_URL: this.evaluationQueue.queueUrl,
        FIXTURES_DIR: FIXTURES_DIR_IN_LAMBDA,
      },
      bundling: {
        // Copia fixtures/ al paquete para la contingencia sin red.
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (inputDir, outputDir) => [`cp -R "${inputDir}/fixtures" "${outputDir}/fixtures"`],
        },
      },
    });
    this.evaluateFn = createFunction('evaluate', {
      timeout: CONSUMER_LAMBDA_TIMEOUT,
      environment: { TABLE_NAME: this.table.tableName, EVENT_BUS_NAME: this.eventBus.eventBusName },
    });
    this.notifyFn = createFunction('notify', {
      timeout: CONSUMER_LAMBDA_TIMEOUT,
      environment: { TABLE_NAME: this.table.tableName },
    });
    // Webhook de Telegram: lee suscriptores en DynamoDB y token/secreto en SSM.
    this.telegramBotFn = createFunction('telegram-bot', {
      timeout: cdk.Duration.seconds(10),
      environment: { TABLE_NAME: this.table.tableName },
    });
    // Contexto `simulateEnabled`: true solo con el booleano true o la cadena 'true'.
    const simulateEnabledCtx: unknown = this.node.tryGetContext('simulateEnabled');
    const simulateEnabled = simulateEnabledCtx === true || simulateEnabledCtx === 'true';

    this.apiFn = createFunction('api', {
      environment: {
        EVALUATION_QUEUE_URL: this.evaluationQueue.queueUrl,
        TABLE_NAME: this.table.tableName,
        SIMULATE_ENABLED: simulateEnabled ? 'true' : 'false',
      },
    });

    // Permisos de mínimo privilegio.
    this.evaluationQueue.grantSendMessages(this.ingestFn);
    this.evaluationQueue.grantSendMessages(this.apiFn);
    this.table.grantReadData(this.apiFn);
    this.table.grantReadWriteData(this.evaluateFn);
    this.eventBus.grantPutEventsTo(this.evaluateFn);
    this.table.grantReadWriteData(this.notifyFn);
    this.table.grantReadWriteData(this.telegramBotFn);

    // Parámetros SSM SecureString: solo se referencian, nunca se crean aquí.
    const botTokenParam = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'BotTokenParam', {
      parameterName: TELEGRAM_BOT_TOKEN_PARAM,
    });
    const webhookSecretParam = ssm.StringParameter.fromSecureStringParameterAttributes(
      this,
      'WebhookSecretParam',
      { parameterName: WEBHOOK_SECRET_PARAM },
    );
    botTokenParam.grantRead(this.notifyFn);
    botTokenParam.grantRead(this.telegramBotFn);
    webhookSecretParam.grantRead(this.telegramBotFn);

    // Function URL del webhook: authType NONE porque Telegram no firma con IAM;
    // el handler rechaza (401) toda petición sin el secreto del webhook.
    this.telegramBotUrl = this.telegramBotFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
    });
    new cdk.CfnOutput(this, 'TelegramWebhookUrl', { value: this.telegramBotUrl.url });

    // API HTTP. Throttling por ruta (routeSettings del stage): `POST /simulate`
    // es estricto porque dispara alertas reales; `GET /stations` es más holgado.
    // Al excederlo API Gateway responde 429.
    this.httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: 'river-ddos-api',
      createDefaultStage: false,
    });
    this.httpApiStage = new apigwv2.HttpStage(this, 'HttpApiStage', {
      httpApi: this.httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: STAGE_RATE_LIMIT, burstLimit: STAGE_BURST_LIMIT },
    });
    const apiIntegration = new apigwv2Integrations.HttpLambdaIntegration('ApiIntegration', this.apiFn);
    const simulateRoutes = this.httpApi.addRoutes({
      path: '/simulate',
      methods: [apigwv2.HttpMethod.POST],
      integration: apiIntegration,
    });
    const stationsRoutes = this.httpApi.addRoutes({
      path: '/stations',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    const readingsRoutes = this.httpApi.addRoutes({
      path: '/stations/{stationId}/readings',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });

    // HttpStage solo expone throttle por defecto; el límite por ruta se fija
    // en CfnStage.routeSettings (clave "<MÉTODO> <ruta>"; propiedades en PascalCase
    // porque el tipo es un objeto JSON sin esquema).
    const cfnStage = this.httpApiStage.node.defaultChild as apigwv2.CfnStage;
    cfnStage.routeSettings = {
      'GET /stations/{stationId}/readings': {
        ThrottlingRateLimit: READINGS_RATE_LIMIT,
        ThrottlingBurstLimit: READINGS_BURST_LIMIT,
      },
      'POST /simulate': {
        ThrottlingRateLimit: simulateRateLimit,
        ThrottlingBurstLimit: simulateBurstLimit,
      },
      'GET /stations': {
        ThrottlingRateLimit: STATIONS_RATE_LIMIT,
        ThrottlingBurstLimit: STATIONS_BURST_LIMIT,
      },
    };
    // Las rutas deben existir antes de que el stage les aplique settings.
    for (const route of [...simulateRoutes, ...stationsRoutes, ...readingsRoutes]) {
      cfnStage.node.addDependency(route);
    }

    // batchSize 1: `notify` y `evaluate` lanzan error si algo falla y SQS reentrega
    // el mensaje completo (no usan batchItemFailures, por eso no se activa).
    this.evaluateFn.addEventSource(
      new lambdaEventSources.SqsEventSource(this.evaluationQueue, { batchSize: 1 }),
    );
    this.notifyFn.addEventSource(
      new lambdaEventSources.SqsEventSource(this.notifyQueue, { batchSize: 1 }),
    );

    this.scheduleIngest(this.ingestFn);

    // Panel: bucket privado servido solo por CloudFront (OAC). `S3BucketOrigin`
    // agrega a la política del bucket el permiso de lectura para la Distribución
    // (sin políticas inline amplias). Se conserva al destruir el stack.
    this.panelBucket = new s3.Bucket(this, 'PanelBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // D6: la CSP usa el comodín de execute-api en vez de la URL exacta de la API,
    // así la Distribución no depende de la API y se evita el ciclo con CORS
    // (que sí referencia el dominio de la Distribución).
    const csp = [
      "default-src 'none'",
      "script-src 'self'",
      // Leaflet y Recharts aplican estilos en línea.
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: ${MAP_TILES_ORIGIN}`,
      `connect-src 'self' https://*.execute-api.${this.region}.amazonaws.com`,
      "font-src 'self'",
      "base-uri 'self'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ');
    const panelHeaders = new cloudfront.ResponseHeadersPolicy(this, 'PanelHeadersPolicy', {
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: HSTS_MAX_AGE,
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
      },
    });
    this.panelDistribution = new cloudfront.Distribution(this, 'PanelDistribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(
          // Cast: con exactOptionalPropertyTypes, Bucket no es asignable a IBucket por `isWebsite` opcional en aws-cdk-lib.
          this.panelBucket as s3.IBucket,
        ),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: panelHeaders,
        compress: true,
      },
      // Con OAC y sin s3:ListBucket, S3 responde 403 a objetos inexistentes.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: cdk.Duration.seconds(10),
      })),
    });

    // CORS: solo el origen de la Distribución y el de desarrollo. Se fija aquí,
    // con la Distribución ya creada, mediante el recurso L1 de la API (la
    // Distribución no depende de la API, por D6, así que no hay ciclo).
    const cfnApi = this.httpApi.node.defaultChild as apigwv2.CfnApi;
    cfnApi.corsConfiguration = {
      allowOrigins: [`https://${this.panelDistribution.distributionDomainName}`, DEV_ORIGIN],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['content-type'],
      maxAge: 3600,
    };

    new cdk.CfnOutput(this, 'PanelUrl', { value: `https://${this.panelDistribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'PanelBucketName', { value: this.panelBucket.bucketName });
    new cdk.CfnOutput(this, 'DistributionId', { value: this.panelDistribution.distributionId });
    new cdk.CfnOutput(this, 'ApiUrl', { value: this.httpApiStage.url });

    // Publicación del panel. Falla en síntesis si falta el build.
    if (!fs.existsSync(path.join(PANEL_DIST_DIR, 'index.html'))) {
      throw new Error('Falta el build del panel. Ejecuta: npm run build:web');
    }
    // Cast: con exactOptionalPropertyTypes, Bucket no es asignable a IBucket (isWebsite opcional).
    const panelBucketRef = this.panelBucket as s3.IBucket;
    const panelSource = s3deploy.Source.asset(PANEL_DIST_DIR);
    // Un BucketDeployment aplica un solo Cache-Control a todo su origen, por eso
    // el build se publica en dos pasadas con filtros complementarios. Las
    // exclusiones también evitan que `prune` borre lo que publica la otra.
    // 1) assets/* con nombre con hash: inmutable por 1 año.
    new s3deploy.BucketDeployment(this, 'PanelAssetsDeployment', {
      sources: [panelSource],
      destinationBucket: panelBucketRef,
      exclude: ['*'],
      include: ['assets/*'],
      cacheControl: [
        s3deploy.CacheControl.setPublic(),
        s3deploy.CacheControl.maxAge(cdk.Duration.days(365)),
        s3deploy.CacheControl.immutable(),
      ],
      distribution: this.panelDistribution,
      distributionPaths: ['/*'],
    });
    // 2) index.html y el resto de archivos sin hash: caché corta.
    new s3deploy.BucketDeployment(this, 'PanelRootDeployment', {
      sources: [panelSource],
      destinationBucket: panelBucketRef,
      exclude: ['assets/*', 'config.json'],
      cacheControl: [
        s3deploy.CacheControl.setPublic(),
        s3deploy.CacheControl.maxAge(cdk.Duration.seconds(60)),
      ],
      distribution: this.panelDistribution,
      distributionPaths: ['/*'],
    });
    // 3) config.json con la URL de la API (D5); no depende del build.
    new s3deploy.BucketDeployment(this, 'PanelConfigDeployment', {
      sources: [s3deploy.Source.jsonData('config.json', { apiUrl: this.httpApiStage.url })],
      destinationBucket: panelBucketRef,
      prune: false,
      cacheControl: [
        s3deploy.CacheControl.setPublic(),
        s3deploy.CacheControl.maxAge(cdk.Duration.seconds(60)),
      ],
      distribution: this.panelDistribution,
      distributionPaths: ['/*'],
    });

    // Relay de outbox: respaldo periódico que republica eventos pendientes.
    // `evaluate` reconoce el input estático `{ "mode": "relay" }`.
    this.outboxRelaySchedule = new scheduler.Schedule(this, 'OutboxRelaySchedule', {
      scheduleName: 'river-ddos-outbox-relay',
      schedule: scheduler.ScheduleExpression.rate(OUTBOX_RELAY_RATE),
      target: new schedulerTargets.LambdaInvoke(this.evaluateFn, {
        input: scheduler.ScheduleTargetInput.fromObject({ mode: 'relay' }),
      }),
    });

    // Métrica de Powertools: namespace RiverDDoS, dimensión `service` (serviceName 'evaluate').
    // Se emite en cada relay (0 si no hay pendientes); sin datos no se considera incumplimiento.
    const outboxAgeMetric = new cloudwatch.Metric({
      namespace: 'RiverDDoS',
      metricName: 'OutboxOldestPendingAgeMs',
      dimensionsMap: { service: 'evaluate' },
      statistic: 'Maximum',
      period: OUTBOX_RELAY_RATE,
    });
    this.outboxAgeAlarm = new cloudwatch.Alarm(this, 'OutboxOldestPendingAgeAlarm', {
      alarmName: 'river-ddos-outbox-oldest-pending-age',
      alarmDescription: 'Hay eventos del outbox sin publicar por más tiempo del umbral.',
      metric: outboxAgeMetric,
      threshold: props?.outboxMaxAgeMs ?? DEFAULT_OUTBOX_MAX_AGE_MS,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    this.createOperationalAlarms();
    this.createDashboard();
  }
  /**
   * Tablero operativo (tarea 8.3, Req 11.8): profundidad de colas, errores de
   * Lambdas y cambios de estado.
   */
  private createDashboard(): void {
    const period = ALARM_PERIOD;
    const queues: ReadonlyArray<readonly [string, sqs.Queue]> = [
      ['evaluation', this.evaluationQueue],
      ['evaluation DLQ', this.evaluationDlq],
      ['notify', this.notifyQueue],
      ['notify DLQ', this.notifyDlq],
    ];
    const fns: ReadonlyArray<readonly [string, nodejs.NodejsFunction]> = [
      ['ingest', this.ingestFn],
      ['evaluate', this.evaluateFn],
      ['notify', this.notifyFn],
      ['telegram-bot', this.telegramBotFn],
      ['api', this.apiFn],
    ];
    // `StateChanged` la emite `evaluate` con dimensiones (service, source, stationId).
    // Se separa por `source` para no mezclar datos reales con simulación.
    const stateChanged = (source: 'ideam' | 'simulation', label: string): cloudwatch.MathExpression =>
      new cloudwatch.MathExpression({
        expression: `SUM(SEARCH('{RiverDDoS,service,source,stationId} MetricName="StateChanged" service="evaluate" source="${source}"', 'Sum', ${period.toSeconds()}))`,
        label,
        period,
      });
    const dashboard = new cloudwatch.Dashboard(this, 'OperationsDashboard', {
      dashboardName: 'river-ddos-operations',
      defaultInterval: cdk.Duration.hours(24),
    });
    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Profundidad de colas (mensajes visibles)',
        width: 12,
        left: queues.map(([label, q]) =>
          q.metricApproximateNumberOfMessagesVisible({ label, period, statistic: 'Maximum' }),
        ),
      }),
      new cloudwatch.GraphWidget({
        title: 'Errores de Lambdas',
        width: 12,
        left: fns.map(([label, fn]) => fn.metricErrors({ label, period, statistic: 'Sum' })),
      }),
    );
    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'StateChanged (cambios de estado de alerta)',
        width: 24,
        left: [stateChanged('ideam', 'Datos reales (IDEAM)'), stateChanged('simulation', 'Simulación')],
      }),
    );
  }

  /**
   * Alarmas operativas (tarea 8.2). Todas notifican a `alertTopic` y tratan la
   * ausencia de datos como no incumplimiento. Las descripciones no incluyen
   * identificadores de chat ni tokens.
   */
  private createOperationalAlarms(): void {
    const action = new cloudwatchActions.SnsAction(this.alertTopic);
    const wire = (alarm: cloudwatch.Alarm): void => {
      alarm.addAlarmAction(action);
    };

    // La alarma de antigüedad del outbox la crea `alert-engine-gaps` 5.2.
    if (!this.outboxAgeAlarm) {
      throw new Error(
        'Falta la alarma de antigüedad del outbox (alert-engine-gaps 5.2): debe crearse antes de las alarmas operativas.',
      );
    }
    wire(this.outboxAgeAlarm);

    // DLQ de cada cola: cualquier mensaje visible es un fallo de procesamiento.
    const dlqs: ReadonlyArray<readonly [string, sqs.Queue]> = [
      ['EvaluationDlq', this.evaluationDlq],
      ['NotifyDlq', this.notifyDlq],
    ];
    for (const [name, dlq] of dlqs) {
      wire(
        new cloudwatch.Alarm(this, `${name}MessagesAlarm`, {
          alarmName: `river-ddos-${name}-messages`,
          alarmDescription: 'La cola de mensajes fallidos (DLQ) tiene mensajes pendientes de revisar.',
          metric: dlq.metricApproximateNumberOfMessagesVisible({
            period: ALARM_PERIOD,
            statistic: 'Maximum',
          }),
          threshold: 1,
          evaluationPeriods: 1,
          datapointsToAlarm: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        }),
      );
    }

    // Errores de cada Lambda: >= 1 en 2 de 2 períodos de 5 min.
    const fns: ReadonlyArray<readonly [string, nodejs.NodejsFunction]> = [
      ['Ingest', this.ingestFn],
      ['Evaluate', this.evaluateFn],
      ['Notify', this.notifyFn],
      ['TelegramBot', this.telegramBotFn],
      ['Api', this.apiFn],
    ];
    for (const [name, fn] of fns) {
      wire(
        new cloudwatch.Alarm(this, `${name}ErrorsAlarm`, {
          alarmName: `river-ddos-${name}-errors`,
          alarmDescription: `La función ${name} tuvo errores en dos períodos consecutivos de 5 minutos.`,
          metric: fn.metricErrors({ period: ALARM_PERIOD, statistic: 'Sum' }),
          threshold: 1,
          evaluationPeriods: 2,
          datapointsToAlarm: 2,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        }),
      );
    }

    // `NotificationFailed` se emite con dimensiones (service, municipio); una alarma
    // exige el conjunto exacto de dimensiones, así que se suman los municipios del catálogo.
    const municipios = [
      ...new Set(STATIONS.flatMap((station) => resolveRecipientMunicipios(station))),
    ];
    const usingMetrics: Record<string, cloudwatch.IMetric> = {};
    municipios.forEach((municipio, i) => {
      usingMetrics[`m${i}`] = new cloudwatch.Metric({
        namespace: 'RiverDDoS',
        metricName: 'NotificationFailed',
        dimensionsMap: { service: 'notify', municipio },
        statistic: 'Sum',
        period: ALARM_PERIOD,
      });
    });
    const failedTotal = new cloudwatch.MathExpression({
      expression: Object.keys(usingMetrics).join(' + '),
      usingMetrics,
      period: ALARM_PERIOD,
      label: 'NotificationFailed',
    });
    wire(
      new cloudwatch.Alarm(this, 'NotificationFailedAlarm', {
        alarmName: 'river-ddos-notification-failed',
        alarmDescription: 'Hubo notificaciones que no pudieron enviarse a los suscriptores en los últimos 5 minutos.',
        metric: failedTotal,
        threshold: 0,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }),
    );
  }

  /**
   * Scheduler horario de `ingest`. La Lambda se declara en la tarea 9.4, que
   * debe llamar `this.scheduleIngest(ingestFn)`. Se hace así porque el
   * Scheduler requiere un target concreto. Los datos del IDEAM tienen hasta
   * ~24 h de retraso; la frecuencia horaria solo acota la latencia de captura.
   */
  public scheduleIngest(ingestFn: lambda.IFunction): scheduler.Schedule {
    this.ingestSchedule = new scheduler.Schedule(this, 'IngestSchedule', {
      scheduleName: 'river-ddos-ingest-hourly',
      schedule: scheduler.ScheduleExpression.rate(cdk.Duration.hours(1)),
      target: new schedulerTargets.LambdaInvoke(ingestFn, {}),
    });
    return this.ingestSchedule;
  }
}
