/**
 * Lee las salidas (Outputs) de un stack de CloudFormation con DescribeStacks
 * y las devuelve como objeto { PanelUrl, ApiUrl, TelegramWebhookUrl, ... }.
 *
 * @param {string} stackName
 * @param {{ send: (command: unknown) => Promise<any> }} [client] cliente inyectable (pruebas)
 * @returns {Promise<Record<string, string>>}
 */
export async function readStackOutputs(stackName, client) {
  if (!stackName) throw new Error('Falta el nombre del stack.');
  let cf = client;
  let DescribeStacksCommand;
  const sdk = await import('@aws-sdk/client-cloudformation');
  DescribeStacksCommand = sdk.DescribeStacksCommand;
  cf ??= new sdk.CloudFormationClient({});
  const res = await cf.send(new DescribeStacksCommand({ StackName: stackName }));
  const stack = res?.Stacks?.[0];
  if (!stack) throw new Error(`No se encontró el stack ${stackName}.`);
  const outputs = {};
  for (const o of stack.Outputs ?? []) {
    if (o.OutputKey && typeof o.OutputValue === 'string') outputs[o.OutputKey] = o.OutputValue;
  }
  return outputs;
}
