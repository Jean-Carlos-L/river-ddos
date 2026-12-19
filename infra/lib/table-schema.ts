/**
 * Definición de la tabla única, sin dependencias de CDK ni de AWS.
 * La usan el stack (`river-ddos-stack.ts`) y la suite de integración con
 * DynamoDB Local, para que ambos creen la tabla con las mismas claves y TTL.
 */
export const TABLE_SCHEMA = {
  tableName: 'river-ddos-table',
  partitionKey: 'pk',
  sortKey: 'sk',
  /** Atributo de DynamoDB TTL (deduplicación de eventos, 24 h). */
  ttlAttribute: 'ttl',
} as const;
