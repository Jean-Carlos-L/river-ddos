import * as cdk from 'aws-cdk-lib';
import { RiverDdosStack } from '../lib/river-ddos-stack';

const app = new cdk.App();

new RiverDdosStack(app, 'RiverDdosStack', {
  description: 'RiverDDoS: monitoreo de tendencia del río Cauca con datos abiertos del IDEAM',
  ...(process.env['CDK_DEFAULT_ACCOUNT'] && process.env['CDK_DEFAULT_REGION']
    ? { env: { account: process.env['CDK_DEFAULT_ACCOUNT'], region: process.env['CDK_DEFAULT_REGION'] } }
    : {}),
});
