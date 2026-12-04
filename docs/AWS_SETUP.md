# Missionmate on AWS — what to create, and how to connect it

This guide sets up the **"start small"** version (about US$65 a month for production, before tax).
Later you make it bigger by changing sizes; the code does not change.

Region for everything: **Asia Pacific (Sydney) `ap-southeast-2`**, except two certificates for
CloudFront, which must be in **US East (N. Virginia) `us-east-1`** (AWS rule).

Replace `example.com` with your own domain everywhere.

| Address | What it is |
|---|---|
| `app.example.com` | The website (organisations sign in here) |
| `admin.example.com` | The super admin panel |
| `auth.example.com` | The sign-in page for the website (Cognito) |
| `admin-auth.example.com` | The sign-in page for the super admin panel (Cognito) |
| `origin.example.com` | The load balancer. Only CloudFront talks to it. |

```
Browser ──► CloudFront (app / admin) ──► S3 (website files)
                       │
                       └── /api/* ──► Load balancer ──► API container (ECS Fargate) ──► RDS PostgreSQL
                                                              │
                                                              └── Cognito (sign-in), SES (email)
```

Do the steps in order. Write every name, ID and password into a password manager as you go.
**Never put passwords or secrets in GitHub.**

---

## 0. Before you start

1. An AWS account with MFA on the root user. Use an IAM Identity Center user or an IAM user for daily work, not root.
2. **Billing → Budgets → Create budget**: monthly cost budget, for example US$100, with an email alert at 80%.
3. The domain in **Route 53 → Hosted zones** (or at your registrar; then you add the DNS records there by hand).
4. Optional but best: two AWS accounts (dev and prod) under AWS Organizations. If you start with one account,
   put `dev` / `prod` in every resource name.

---

## 1. Certificates (ACM)

**In `us-east-1` (for CloudFront)**, request one public certificate with these names, DNS validation:

- `app.example.com`, `admin.example.com`, `auth.example.com`, `admin-auth.example.com`

**In `ap-southeast-2` (for the load balancer)**, request one public certificate for:

- `origin.example.com`, `app.example.com`, `admin.example.com`

Click **Create records in Route 53** for both. Wait until they show **Issued**.

> The load balancer needs `app` and `admin` in its certificate because CloudFront forwards the original
> `Host` header (the API uses it to keep the website and the admin panel apart).

---

## 2. Network (VPC)

**VPC → Create VPC → "VPC and more"**

| Setting | Value |
|---|---|
| Name | `missionmate` |
| IPv4 CIDR | `10.20.0.0/16` |
| Availability Zones | 2 |
| Public subnets | 2 |
| Private subnets | 2 |
| NAT gateways | **None** (saves about US$43 a month) |
| VPC endpoints | **S3 Gateway** |

The API containers run in the public subnets with a public IP, so they can reach Cognito, SES and the AI
service without a NAT gateway. The security groups below make sure nothing on the internet can reach them
directly. The database stays in the private subnets.

### Security groups (VPC → Security groups → Create)

| Name | Inbound rules |
|---|---|
| `mm-alb` | HTTPS 443 from the **managed prefix list** `com.amazonaws.global.cloudfront.origin-facing` (only CloudFront) |
| `mm-api` | TCP 8080 from security group `mm-alb` |
| `mm-db` | PostgreSQL 5432 from security group `mm-api` |

Outbound: leave "all traffic" on `mm-api` (it calls Cognito, SES, AI). On `mm-alb` and `mm-db` you can limit
outbound to the `mm-api` group.

---

## 3. Database (RDS PostgreSQL)

**RDS → Create database → Standard create**

| Setting | Value |
|---|---|
| Engine | PostgreSQL **17** |
| Template | Production (then change the settings below) |
| Availability | **Single-AZ** to start (Multi-AZ later doubles the cost but adds automatic fail-over) |
| DB instance identifier | `missionmate-prod` |
| Master username | `mm_master` |
| Credentials management | **Managed in AWS Secrets Manager** |
| Instance class | Burstable → **db.t4g.micro** (later db.t4g.small / medium) |
| Storage | gp3, **20 GB**, storage autoscaling on (max 100 GB) |
| VPC | `missionmate`, DB subnet group = the 2 **private** subnets |
| Public access | **No** |
| Security group | `mm-db` (remove `default`) |
| Initial database name | leave **empty** (the bootstrap step creates it) |
| Backups | 7 days, encryption **on** |
| Deletion protection | **on** |
| Performance Insights | on (free for 7 days of history) |

When it is ready, copy the **endpoint** (e.g. `missionmate-prod.xxxx.ap-southeast-2.rds.amazonaws.com`).

### Two database logins for the app

The bootstrap script (step 9) creates them:

- `missionmate_app`: owns the `missionmate` database. The API uses it for platform tables, schema changes and server functions.
- `missionmate_web`: the low-privilege login for website requests. It has **no rights of its own**; it can only switch to the
  `authenticated` role, where the row level security rules decide every row. Even a bug in a query cannot reach other
  organisations or the platform tables through it.

Make two strong random passwords now (at least 32 characters, letters and numbers only, so no URL escaping is needed).

---

## 4. Secrets (Secrets Manager)

**Secrets Manager → Store a new secret → Other type of secret → Plaintext**. One secret per value:

| Secret name | Value |
|---|---|
| `missionmate/prod/database-url` | `postgres://missionmate_app:APP_PASSWORD@ENDPOINT:5432/missionmate?sslmode=require` |
| `missionmate/prod/database-url-web` | `postgres://missionmate_web:WEB_PASSWORD@ENDPOINT:5432/missionmate?sslmode=require` |
| `missionmate/prod/oidc-app-client-secret` | (from step 5, app client secret) |
| `missionmate/prod/oidc-admin-client-secret` | (from step 5, admin client secret) |
| `missionmate/prod/anthropic-api-key` | your AI key (only if you use the AI features) |
| `missionmate/prod/resend-api-key` | only if you keep Resend for emails instead of SES |

---

## 5. Sign-in (Amazon Cognito) — two user pools

### 5a. Website user pool

**Cognito → Create user pool**

- Application type: **Traditional web application**, name `missionmate-web`
- Sign-in identifiers: **Email**
- Self-registration: **on** (people create their account with the email they were invited with; without an
  organisation membership they only see "You are not in any organisation yet")
- Required attributes: email
- Return URL: `https://app.example.com/api/auth/callback`

Then open the pool and set:

| Where | Setting |
|---|---|
| Feature plan | **Essentials** (needed for the modern sign-in page and `prompt=login`) |
| Authentication → Sign-in | Password: minimum 12 characters. MFA: **Optional**, Authenticator apps (recommended) |
| Authentication → Sign-up | Attributes to verify: **email**. Keep the original value until verified: **on** |
| Threat protection (Plus plan only) | skip for now |
| Authentication → Email | Start with "Send email with Cognito"; switch to SES (step 7) before going live |
| Branding → Domain | **Custom domain** `auth.example.com` with the us-east-1 certificate. Add the CNAME it shows to Route 53 |
| Branding → Managed login | Style it: Missionmate logo, colours |
| App clients → the client | **Client secret: yes** (confidential client). OAuth grant: **Authorization code** only. Scopes: `openid`, `email`, `profile` |
| App client → Login pages | Allowed callback URL: `https://app.example.com/api/auth/callback`. Allowed sign-out URL: `https://app.example.com/login` |
| App client → Token expiry | ID token 60 min, access token 60 min, refresh token 1 day (the app throws the refresh token away and keeps its own 15-minute session) |

Copy: **User pool ID**, **App client ID**, **App client secret** (→ Secrets Manager), and the **issuer**:
`https://cognito-idp.ap-southeast-2.amazonaws.com/<User pool ID>`

**Google sign-in (optional):** Social and external providers → Add → Google (create OAuth credentials in Google Cloud,
redirect URI `https://auth.example.com/oauth2/idpresponse`). Map attributes: `email`→email, `email_verified`→email_verified,
`given_name`, `family_name`. Then tick Google in the app client's identity providers.

**Microsoft sign-in:** Cognito cannot use Microsoft's "any account" (`common`) address. Add each customer
organisation's own Microsoft tenant as an **OpenID Connect** provider (issuer `https://login.microsoftonline.com/<tenant-id>/v2.0`),
name it, and add that name to the API setting `TRUSTED_EMAIL_IDPS` only if you trust that tenant's email addresses.

### 5b. Super admin user pool (separate, stricter)

Create a second pool, `missionmate-admin`, the same way, but:

- Self-registration: **off** (only you create users)
- MFA: **Required**, Authenticator apps
- Password minimum: 14
- Domain: `admin-auth.example.com`
- App client callback: `https://admin.example.com/api/admin-auth/callback`, sign-out: `https://admin.example.com/login`
- **Users → Create user**: your super admin email, "Send an email invitation". On first sign-in you set a password and an authenticator app.

---

## 6. Container registry (ECR)

**ECR → Create repository**: `missionmate-api`, private, scan on push **on**, encryption AES-256.
Add a lifecycle rule: keep the last 20 images.

---

## 7. Email (SES)

1. **SES → Identities → Create identity → Domain** `example.com`, Easy DKIM. Add the records to Route 53 (button).
2. **Request production access** (Account dashboard). Until AWS approves it, SES only sends to verified addresses.
3. Set the API to `EMAIL_PROVIDER=ses`, `EMAIL_FROM=Missionmate <no-reply@example.com>`.
4. In both Cognito pools: Authentication → Email → **Send email with Amazon SES**, from `no-reply@example.com`.

---

## 8. The API (ECS Fargate + load balancer)

### 8a. IAM roles

- **Task execution role** `mm-api-execution`: AWS managed policy `AmazonECSTaskExecutionRolePolicy`, plus
  `secretsmanager:GetSecretValue` on `arn:aws:secretsmanager:ap-southeast-2:<account>:secret:missionmate/prod/*`.
- **Task role** `mm-api-task` (what the running code may do): `ses:SendEmail` on your SES identity. Nothing else.

### 8b. Task definition

**ECS → Task definitions → Create new → (JSON or form)**

| Setting | Value |
|---|---|
| Family | `missionmate-api` |
| Launch type | Fargate, **Linux / ARM64** |
| CPU / memory | **0.25 vCPU / 1 GB** to start (0.5 vCPU / 1 GB at ~20 organisations) |
| Task execution role / Task role | `mm-api-execution` / `mm-api-task` |
| Container name | `api` (the deploy workflow uses this name) |
| Image | `<account>.dkr.ecr.ap-southeast-2.amazonaws.com/missionmate-api:latest` (the first deploy replaces it) |
| Port | 8080 TCP |
| Read-only root file system | off for now (Deno keeps its download cache in the image; turn this on once tested) |
| Log driver | awslogs, group `/ecs/missionmate-api`, retention 30 days |

**Environment variables** (plain):

| Name | Value |
|---|---|
| `APP_ORIGIN` | `https://app.example.com` |
| `ADMIN_ORIGIN` | `https://admin.example.com` |
| `OIDC_APP_ISSUER` | `https://cognito-idp.ap-southeast-2.amazonaws.com/<web pool id>` |
| `OIDC_APP_CLIENT_ID` | web app client id |
| `OIDC_APP_DOMAIN` | `https://auth.example.com` |
| `OIDC_ADMIN_ISSUER` | `https://cognito-idp.ap-southeast-2.amazonaws.com/<admin pool id>` |
| `OIDC_ADMIN_CLIENT_ID` | admin app client id |
| `OIDC_ADMIN_DOMAIN` | `https://admin-auth.example.com` |
| `SESSION_IDLE_MINUTES` | `15` |
| `SESSION_MAX_HOURS` | `12` |
| `ADMIN_SESSION_MAX_HOURS` | `4` |
| `EMAIL_PROVIDER` | `ses` |
| `EMAIL_FROM` | `Missionmate <no-reply@example.com>` |
| `TRUSTED_EMAIL_IDPS` | `Google` (plus the names of Microsoft tenants you trust) |
| `DB_POOL_SIZE` | `10` |
| `AWS_REGION` | `ap-southeast-2` |

**Secrets** (ValueFrom = the secret ARN):

| Name | Secret |
|---|---|
| `DATABASE_URL` | `missionmate/prod/database-url` |
| `DATABASE_URL_WEB` | `missionmate/prod/database-url-web` |
| `OIDC_APP_CLIENT_SECRET` | `missionmate/prod/oidc-app-client-secret` |
| `OIDC_ADMIN_CLIENT_SECRET` | `missionmate/prod/oidc-admin-client-secret` |
| `ANTHROPIC_API_KEY` | `missionmate/prod/anthropic-api-key` (if used) |

### 8c. Load balancer

**EC2 → Target groups → Create**: type **IP addresses**, name `mm-api`, protocol HTTP, port 8080, VPC `missionmate`,
health check path `/api/health`, healthy threshold 2, interval 15 s.

**EC2 → Load balancers → Create → Application Load Balancer**

| Setting | Value |
|---|---|
| Name | `mm-alb`, Internet-facing, IPv4 |
| Subnets | the 2 **public** subnets |
| Security group | `mm-alb` |
| Listener | HTTPS 443, certificate `origin.example.com` (Sydney), security policy `ELBSecurityPolicy-TLS13-1-2-2021-06` |
| Default action | **Return fixed response 403** |
| Attributes | Idle timeout **180** seconds (AI reports can take a while), "Drop invalid header fields" **on** |

Then add a **listener rule**: IF HTTP header `X-Origin-Verify` equals `<a long random value>` THEN forward to `mm-api`.
CloudFront sends that header (step 10); anyone calling the load balancer directly gets 403.

Route 53: `origin.example.com` → Alias → the load balancer.

### 8d. Cluster and service

**ECS → Clusters → Create** `missionmate` (Fargate only). Then **Create service**:

| Setting | Value |
|---|---|
| Task definition | `missionmate-api` (latest) |
| Service name | `missionmate-api` |
| Desired tasks | **1** (2 later, for no downtime when a task restarts) |
| Networking | VPC `missionmate`, the 2 **public** subnets, security group `mm-api`, **Public IP on** |
| Load balancing | `mm-alb`, existing target group `mm-api`, container `api:8080` |
| Deployment | rolling, minimum 100 %, maximum 200 %, deployment circuit breaker with rollback **on** |

(The first task will fail until steps 9 and 11 are done. That is expected.)

---

## 9. First-time database setup (one-off tasks)

The database is private, so you run these commands **as one-off tasks inside the VPC** (ECS → Clusters → missionmate →
Tasks → **Run new task**, same task definition, same subnets/security group, "Public IP" on, and **Container overrides →
Command**). For the bootstrap, also add the environment overrides shown.

1. **Bootstrap** (creates the two logins, the request roles and the `missionmate` database) — once:
   - Command: `deno,run,--allow-net,--allow-env,--allow-read=/app,--config,deno.json,scripts/bootstrap-db.ts`
   - Environment overrides: `MASTER_DATABASE_URL=postgres://mm_master:<master password>@<endpoint>:5432/postgres?sslmode=require`,
     `APP_DB_PASSWORD=<app password>`, `WEB_DB_PASSWORD=<web password>`
   - The master password is in the RDS-managed secret. Remove these overrides afterwards (they are only in that one task).
2. **Migrate** (creates the platform tables; the deploy workflow runs this on every deploy too):
   - Command: `deno,run,--allow-net,--allow-env,--allow-read=/app,--config,deno.json,scripts/migrate.ts`
3. **Your super admin**:
   - Command: `deno,run,--allow-net,--allow-env,--allow-read=/app,--config,deno.json,scripts/add-super-admin.ts,you@example.com`

Check each task's logs in CloudWatch (`/ecs/missionmate-api`).

---

## 10. Websites (S3 + CloudFront)

### Buckets

Create two **private** buckets (Block all public access **on**, versioning on, SSE-S3):
`missionmate-prod-app` and `missionmate-prod-admin`.

### CloudFront: the website (`app.example.com`)

**CloudFront → Create distribution**

- **Origin 1:** S3 bucket `missionmate-prod-app`, **Origin access control (OAC)** → create, then copy the bucket policy it gives you into the bucket.
- **Origin 2:** `origin.example.com` (HTTPS only, TLS 1.2), custom header **`X-Origin-Verify: <the same random value as the ALB rule>`**.
- **Default behavior** (website files): origin 1, Redirect HTTP to HTTPS, cache policy *CachingOptimized*,
  response headers policy → create `mm-security` (below).
- **Behavior `/api/*`**: origin 2, Redirect HTTP to HTTPS, **allowed methods: all**, cache policy **CachingDisabled**,
  origin request policy **AllViewer** (forwards the Host header, cookies and query strings), response headers policy `mm-security`.
- Alternate domain `app.example.com`, the us-east-1 certificate, default root object `index.html`.
- **Error pages:** 403 and 404 → response page `/index.html`, HTTP 200 (so links like `/grants/123` work).
- Route 53: `app.example.com` → Alias → the distribution.

**Response headers policy `mm-security`:** Strict-Transport-Security (2 years, include subdomains), X-Content-Type-Options,
X-Frame-Options **DENY**, Referrer-Policy **same-origin**, and Content-Security-Policy:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://auth.example.com
```

(Check the website once with this policy; if a screen needs another source, add only that source.)

### CloudFront: the admin panel (`admin.example.com`)

The same, with bucket `missionmate-prod-admin`, alternate domain `admin.example.com`, and `https://admin-auth.example.com`
in `form-action`. **Recommended:** attach an AWS WAF web ACL that only allows your own IP addresses (about US$6 a month).

---

## 11. GitHub → AWS deploys

1. **IAM → Identity providers → Add**: OpenID Connect, URL `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com`.
2. **IAM → Roles → Create** `mm-github-deploy`, trusted entity = that provider, condition
   `token.actions.githubusercontent.com:sub` = `repo:Mission-mate/missionmate_Governley:environment:prod` (and one for `dev`).
   Permissions (keep them this narrow):
   - ECR push to `missionmate-api`
   - `ecs:DescribeServices`, `ecs:UpdateService`, `ecs:RunTask`, `ecs:DescribeTasks`, `ecs:DescribeTaskDefinition`, `ecs:RegisterTaskDefinition`
   - `iam:PassRole` on `mm-api-execution` and `mm-api-task`
   - `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject` on the two buckets
   - `cloudfront:CreateInvalidation` on the two distributions
3. **GitHub → Settings → Environments → New**: `prod` (add yourself as **required reviewer**, and set
   **Deployment branches** to `prod` only) and `dev` (deployment branch `dev` only). In each, add these **variables**:
   `AWS_REGION`, `AWS_DEPLOY_ROLE_ARN`, `ECR_REPOSITORY`, `ECS_CLUSTER`, `ECS_SERVICE`, `ECS_TASK_FAMILY`,
   `APP_BUCKET`, `ADMIN_BUCKET`, `APP_DISTRIBUTION_ID`, `ADMIN_DISTRIBUTION_ID`.
4. **GitHub → Settings → Secrets and variables → Actions → Variables** (repository level): add `DEPLOY_ENABLED` = `true`.
   Until this is set, pushes do not try to deploy.
5. Branches: **`dev`** = test site, **`prod`** = live site. A push to `dev` deploys dev. To go live, open a pull request
   `dev → prod`; merging it deploys prod (after your approval). Protect `prod` in **Settings → Branches**: require a pull
   request, no force push, no deletion. Each deploy builds the API image, runs the migrations, rolls out the API and
   uploads both websites. You can re-run a deploy from **Actions → Deploy → Run workflow** (pick the branch).

---

## 12. Check that it works

1. `https://app.example.com/api/health` → `{"ok":true}`
2. `https://admin.example.com` → sign in with your super admin (password + authenticator code).
3. Create an organisation with yourself as owner. The invitation email arrives.
4. `https://app.example.com` → Sign in → create an account with the invited email → you land in the organisation.
5. Create a second organisation in the admin panel and add yourself as a member → sign in again → you get
   **Choose an organisation**, and the profile menu lists the other organisation.
6. Leave the website alone for 14 minutes → the warning appears; at 15 minutes you are signed out.

---

## Running it on your computer (development)

You need Node 22, Deno 2 and PostgreSQL 16+.

```bash
# 1. database (once)
createdb missionmate_dev
cd server
export DATABASE_URL=postgres://localhost:5432/missionmate_dev
deno task migrate
deno task add-super-admin you@example.com

# 2. a DEV Cognito pool (or the dev AWS account's) with these extra URLs on the app clients:
#    callback http://localhost:5173/api/auth/callback   sign-out http://localhost:5173/login
#    callback http://localhost:5174/api/admin-auth/callback   sign-out http://localhost:5174/login
export APP_ORIGIN=http://localhost:5173 ADMIN_ORIGIN=http://localhost:5174 COOKIE_SECURE=false TRUST_PROXY=false
export OIDC_APP_ISSUER=… OIDC_APP_CLIENT_ID=… OIDC_APP_CLIENT_SECRET=… OIDC_APP_DOMAIN=…
export OIDC_ADMIN_ISSUER=… OIDC_ADMIN_CLIENT_ID=… OIDC_ADMIN_CLIENT_SECRET=… OIDC_ADMIN_DOMAIN=…
deno task dev                 # API on http://localhost:8080

# 3. in another terminal, from the repository root
npm run dev                   # website on http://localhost:5173
npm run dev:admin             # super admin panel on http://localhost:5174

# tests (need a local Postgres; set TEST_PG_ADMIN_URL if it is not on /tmp:5433)
cd server && deno task test
```

---

## Security summary (what protects what)

| Risk | Protection |
|---|---|
| Someone from one organisation reading another's data | Each organisation has its own schema. The database rules check membership **in that organisation** for every row; the API also checks membership on every request (tested). |
| A bug in a database query | Website requests use a login with no rights of its own (`missionmate_web`); it can only become `authenticated`, where the rules apply. |
| Stolen session from JavaScript (XSS) | No tokens in the browser. The session cookie is HttpOnly, Secure, SameSite=Strict, `__Host-` (this exact site only). Strict CSP on the website. |
| Other websites making requests as you (CSRF) | Every change needs the exact Origin of our site **and** a custom header; SameSite=Strict cookie. |
| Walking away from the computer | 15 minutes without activity → signed out, checked by the server (background refreshes do not count). 12-hour maximum. Signing in again always asks for the password (`prompt=login` + `auth_time` check). |
| Database copy / backup leak | Only SHA-256 hashes of session tokens are stored. RDS encryption. |
| Someone taking over an invitation | Accounts are linked only by a **verified** email address. |
| Super admin account | Separate Cognito pool, MFA required, no self sign-up, separate cookie and site, shorter sessions, optional IP allowlist. Every action is in the audit log. Super admins see counts and members, not organisations' records. |
| Calling the API around CloudFront | The load balancer only accepts CloudFront's IP ranges and the secret `X-Origin-Verify` header. |
| Leaked deploy keys | There are none: GitHub uses short-lived OIDC credentials limited to deploying. |

---

## Not moved yet (next step)

These still need their AWS version. Until then, the screens show a clear message instead of failing silently:

1. **File uploads and downloads** → S3 with short-lived signed links, one folder per organisation.
2. **Live updates** (chat, grants, planner) → AWS AppSync Events. Until then the screens update when they refresh.
3. **Scheduled jobs** (membership expiry, nightly reconciles) and the two record triggers → EventBridge Scheduler
   → one-off ECS task that runs each job for every organisation.
4. Calendar sync (was already not connected).
5. Moving the current Supabase data into its own organisation (when you are ready to switch).
