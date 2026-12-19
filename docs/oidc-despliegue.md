# Despliegue con OIDC (GitHub Actions → AWS)

El flujo `.github/workflows/deploy.yml` se autentica en AWS mediante OIDC. No hay claves de acceso almacenadas en GitHub ni en el repositorio. Este documento describe la configuración de IAM que el flujo necesita.

Reemplace los marcadores `<…>` con los valores de su cuenta. No guarde en el repositorio ningún valor secreto; el ID de cuenta y el ARN del rol no son secretos, pero tampoco hace falta publicarlos.

## 1. Proveedor de identidad OIDC

Se crea una sola vez por cuenta de AWS:

- URL del proveedor: `https://token.actions.githubusercontent.com`
- Audiencia (`aud`): `sts.amazonaws.com`

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com
```

Si la cuenta ya tiene este proveedor, reutilícelo.

## 2. Política de confianza del rol

El rol solo puede ser asumido por el repositorio `Jean-Carlos-L/river-ddos` cuando el job se ejecuta con `environment: production`. El `sub` del token tiene la forma `repo:<organización>/<repositorio>:environment:<entorno>`.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<ID_CUENTA>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:Jean-Carlos-L/river-ddos:environment:production"
        }
      }
    }
  ]
}
```

Notas:

- Use `StringEquals` y no `StringLike` con comodines. Así ninguna otra rama, etiqueta, entorno o repositorio puede asumir el rol.
- Con `environment: production`, el despliegue queda sujeto a las reglas de protección del entorno (aprobación manual).
- Si renombra el repositorio, actualice el `sub`. Ver `docs/despliegue-renombrado.md`.

## 3. Permisos mínimos del rol de despliegue

`npm run deploy` ejecuta `cdk deploy`. Con el bootstrap estándar de CDK (qualifier `hnb659fds`), el despliegue no necesita permisos directos sobre los recursos de la aplicación. Delega en los roles que crea el bootstrap. El rol de GitHub solo necesita asumir esos roles y leer la versión del bootstrap.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AsumirRolesDeBootstrapCDK",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": [
        "arn:aws:iam::<ID_CUENTA>:role/cdk-hnb659fds-deploy-role-<ID_CUENTA>-<REGION>",
        "arn:aws:iam::<ID_CUENTA>:role/cdk-hnb659fds-file-publishing-role-<ID_CUENTA>-<REGION>",
        "arn:aws:iam::<ID_CUENTA>:role/cdk-hnb659fds-image-publishing-role-<ID_CUENTA>-<REGION>",
        "arn:aws:iam::<ID_CUENTA>:role/cdk-hnb659fds-lookup-role-<ID_CUENTA>-<REGION>"
      ]
    },
    {
      "Sid": "LeerVersionDeBootstrap",
      "Effect": "Allow",
      "Action": "ssm:GetParameter",
      "Resource": "arn:aws:ssm:<REGION>:<ID_CUENTA>:parameter/cdk-bootstrap/hnb659fds/version"
    },
    {
      "Sid": "LeerEstadoDelStack",
      "Effect": "Allow",
      "Action": "cloudformation:DescribeStacks",
      "Resource": "arn:aws:cloudformation:<REGION>:<ID_CUENTA>:stack/RiverDdosStack/*"
    }
  ]
}
```

Qué hace cada rol de bootstrap:

| Rol | Uso |
|---|---|
| `deploy-role` | Crea y actualiza el stack en CloudFormation. |
| `file-publishing-role` | Sube los *assets* (código de las Lambdas, panel web) al bucket de bootstrap. |
| `image-publishing-role` | Requerido por el bootstrap; este proyecto no usa imágenes. |
| `lookup-role` | Consultas de contexto durante la síntesis. |

CloudFormation crea los recursos con el rol `cdk-hnb659fds-cfn-exec-role-…`, que define el bootstrap. Ese rol es el que tiene los permisos amplios, no el rol de GitHub. Si usó otro qualifier en `cdk bootstrap`, cámbielo en los ARN.

La Prueba de Humo (`scripts/smoke-test.mjs`) consulta las salidas del stack con `cloudformation:DescribeStacks`. Si el script necesita otras llamadas de lectura, agréguelas a este rol de forma explícita y con el recurso acotado.

## 4. Configuración en GitHub

1. Cree el entorno `production` en *Settings → Environments* y agregue revisores obligatorios.
2. Cree la variable de repositorio `AWS_DEPLOY_ROLE_ARN` con el ARN del rol (es una variable, no un secreto).
3. Opcional: la variable `AWS_REGION`. Si falta, el flujo usa `us-east-1`.
4. El flujo declara `permissions: id-token: write, contents: read`. No agregue más permisos.

## 5. Verificación

- Ejecute el flujo *Deploy* desde *Actions* y apruebe el entorno `production`. El paso *Autenticar en AWS (OIDC)* debe terminar sin claves de acceso.
- Para comprobar la confianza, ejecute el flujo desde una rama sin entorno: debe fallar con `Not authorized to perform sts:AssumeRoleWithWebIdentity`.
- Revise en CloudTrail los eventos `AssumeRoleWithWebIdentity` del rol.

## Referencias

- [Configuración de OIDC de GitHub con AWS](https://docs.github.com/es/actions/security-for-github-actions/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services)
- [Bootstrap de AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html)
