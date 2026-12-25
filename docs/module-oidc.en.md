# OpenID Connect / Single Sign-On

ISMS Builder supports provider-independent OIDC sign-in alongside local password authentication. Zitadel can be used as a local identity provider; the implementation is not Zitadel-specific.

## Flow

1. The browser opens `/auth/oidc/start`.
2. The server loads discovery metadata and creates state, nonce, a PKCE verifier and a random browser binding.
3. The browser binding is stored in a host-only, `HttpOnly` cookie with `SameSite=Lax` under `/auth/oidc`, plus `Secure` when using HTTPS.
4. The browser authenticates with the identity provider.
5. `/auth/oidc/callback` validates state together with the browser binding, then code, PKCE, nonce, issuer, audience and signature. A successfully used transaction is single-use; a wrong browser binding neither consumes it nor clears its cookie.
6. A matching claim mapping and a linked local account are required. If an already linked account has no matching rule, all of that account's existing sessions are revoked.
7. The server creates its own local JWT session and redirects to the application.

Provider ID and access tokens are neither stored in the browser nor used as `sm_session`.

## Provider application

Configure the provider application with:

- Authorization Code Flow
- PKCE using S256
- the exact redirect URI from `OIDC_REDIRECT_URI`, typically `https://isms.example.com/auth/oidc/callback`
- scopes `openid profile email`
- `email` and `email_verified` for initial account linking
- the role and group claims referenced by `OIDC_AUTH_MAPPING`
- suitable `amr` and/or `acr` claims in the ID token when organization-wide 2FA is required

Claims may be returned in the ID token or a JSON UserInfo response. UserInfo `sub` must match the ID token subject. Protocol and MFA claims (`sub`, `iss`, `aud`, `exp`, `iat`, `nonce`, `azp`, `amr`, `acr`) are evaluated from the validated ID token; conflicting UserInfo values are rejected. For other claim conflicts, the ID token takes precedence. If UserInfo is unavailable or invalid, the validated ID-token claims are used. Signed JWT UserInfo responses are not separately validated and are treated like unusable UserInfo.

For initial linking, `email` and `email_verified` must come atomically from the same claim source. When both fields are present in parallel in the ID token and UserInfo, they must match including their presence; otherwise login is denied. In particular, a verification status from UserInfo cannot be combined with a different email address from the ID token. A complete pair may also come exclusively from UserInfo.

## Configuration

| Variable | Purpose |
|---|---|
| `OIDC_ENABLED` | Set to `true` to enable OIDC. Otherwise the login remains disabled. OIDC is always disabled when `DEMO_HOSTING=true`. |
| `OIDC_ISSUER` | Exact issuer from the discovery document. |
| `OIDC_CLIENT_ID` | Provider application client ID. |
| `OIDC_CLIENT_SECRET` | Client secret, except when using `OIDC_TOKEN_ENDPOINT_AUTH_METHOD=none`. |
| `OIDC_REDIRECT_URI` | Fixed publicly reachable callback URI; never derived from the Host header. |
| `OIDC_SCOPES` | Space-separated scopes; must include `openid`. Default `openid profile email`. |
| `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | `client_secret_basic`, `client_secret_post` or `none`. |
| `OIDC_ID_TOKEN_ALGS` | Allowed asymmetric algorithms; default `RS256,ES256,PS256,EdDSA`. |
| `OIDC_AUTH_MAPPING` | Ordered JSON array for RBAC mapping; at least one complete rule is required. |
| `OIDC_MFA_AMR_VALUES` | Comma-separated accepted `amr` values, for example `otp,hwk`. |
| `OIDC_MFA_ACR_VALUES` | Comma-separated accepted `acr` values. |
| `OIDC_HTTP_TIMEOUT_MS` | Timeout for discovery, token, UserInfo and JWKS requests; default 10000. |
| `OIDC_TRANSACTION_TTL_SECONDS` | Login transaction lifetime; default 600. |
| `OIDC_ALLOW_INSECURE_HTTP` | Allows HTTP outside production for loopback targets only; default `false`. |

Production requires HTTPS and secure cookies for the issuer, redirect URI and all provider endpoints; `OIDC_ALLOW_INSECURE_HTTP` is ignored there. Outside production, HTTP is allowed only for reserved loopback names such as `localhost` and actual loopback IPs in 127/8 or `::1`, and only with `OIDC_ALLOW_INSECURE_HTTP=true`. Hostnames such as `127.evil.example` are not loopback. Jest tests may use HTTP. Behind a reverse proxy, `TRUST_PROXY` must be configured correctly so the HTTPS callback is recognized as such; otherwise login is rejected before token exchange or account changes.

Discovery, token, UserInfo and JWKS responses are limited to 1 MiB; redirects are not followed.

## Role and group mapping

`OIDC_AUTH_MAPPING` is a JSON array evaluated from top to bottom. The first matching rule wins. A claim may be a string or an array of strings. Matching is case-sensitive. Dot notation addresses nested claims.

```json
[
  {
    "claim": "groups",
    "value": "ISMS-Admins",
    "role": "admin",
    "domain": "Global",
    "functions": ["ciso", "admin_notify"]
  },
  {
    "claim": "realm_access.roles",
    "value": "isms-editor",
    "role": "editor",
    "domain": "IT",
    "functions": ["qmb"]
  }
]
```

For a `.env` file, put the same array on one single-quoted line:

```dotenv
OIDC_AUTH_MAPPING='[{"claim":"groups","value":"ISMS-Admins","role":"admin","domain":"Global","functions":["ciso","admin_notify"]},{"claim":"realm_access.roles","value":"isms-editor","role":"editor","domain":"IT","functions":["qmb"]}]'
```

### Zitadel: native roles without an action

Zitadel can return roles as an object instead of a string array. After enabling **Return user roles during authentication**, the existing path can be addressed directly; a `flatRoles` action is not required. Example with placeholders:

```dotenv
OIDC_AUTH_MAPPING='[{"claim":"urn:zitadel:iam:org:project:<PROJECT_ID>:roles.<ROLE_KEY>.<ORG_ID>","value":"<ORG_DOMAIN>","role":"admin","domain":"Global","functions":["ciso","admin_notify"]}]'
```

The path reads the project roles claim, then the role key and finally the organization ID. `value` is the associated organization domain. This keeps the assignment scoped to project, role and organization.

Every rule must contain the complete `role`, `domain` and `functions` tuple; `functions` may be an empty array. On every sign-in, these three values fully replace the previous corresponding RBAC values. There is no inheritance or retention of unconfigured local privileges. Login is denied when no rule matches; for an already linked account, all existing sessions are revoked and the session cookie is cleared. Other authorization changes also revoke the user's existing sessions.

`sections` is not part of OIDC mapping and is rejected in rules. The existing local field remains unchanged during OIDC sign-ins. It is currently a local profile/administration field and **not a server-side enforced access restriction**. The application's role, domain and function checks remain authoritative.

Valid roles match `ROLE_RANK` in `server/auth.js`: `reader`, `revision`, `editor`, `dept_head`, `qmb`, `contentowner`, `auditor` and `admin`. Valid functions are `ciso`, `dso`, `qmb`, `bcm_manager`, `dept_head`, `auditor`, `admin_notify` and `revision`.

## Local account linking

- An existing `(issuer, sub)` link selects that local account.
- Initial linking requires boolean `email_verified=true` and exactly one local account with that email address.
- Ambiguous email matches, unknown users, duplicate identity links and conflicts with another linked identity are denied.
- Unknown users are not auto-provisioned.
- Local password sign-in remains available. Local password-change requirements apply only to local password sessions.
- An administrator can remove current links through `DELETE /admin/users/:username/oidc`. This revokes the user's existing sessions. A later sign-in with the same verified email can automatically create a new link; the endpoint is not a permanent OIDC block.
- Production reset and demo password maintenance also remove OIDC links.

## MFA and sessions

ISMS Builder does not request a local TOTP code after OIDC sign-in. The provider is responsible for MFA. When organization `require2FA` is enabled, at least one check must be configured using `OIDC_MFA_AMR_VALUES` or `OIDC_MFA_ACR_VALUES`; if both are configured, both must match. Otherwise login is denied.

The local session contains `authSource: "oidc"` and a session-specific `mfaVerified`. This flag is `true` only when the configured provider MFA checks passed; not every OIDC login is automatically MFA-verified.

The OIDC session cookie uses `HttpOnly` and `SameSite=Lax` so it is sent during the provider's top-level return and the immediate follow-up redirect; HTTPS adds `Secure`. Local password sign-in continues to use `SameSite=Strict`.

When enabling organization-wide 2FA enforcement through `PUT /admin/security`, an OIDC session relies exclusively on this `mfaVerified` flag; a locally stored TOTP secret does not replace proof from the provider. The `require2FA` request field must be boolean. Other JSON types are rejected before the MFA check and without changing stored settings with `400 INVALID_REQUIRE_2FA`.

Local logout revokes the local session. Provider logout or disablement does not automatically revoke existing local JWTs. Removing a link or performing a reset also does not invalidate an already started callback through a revocation epoch. The transaction store is process-local, capped at 1000 entries and single-use; a deployment with multiple application replicas requires shared transaction storage first. Rate limiting for OIDC start and callback is not currently implemented.

## Local Zitadel test instance

A local test configuration can look like this:

```dotenv
OIDC_ENABLED=true
OIDC_ISSUER=http://localhost:8080
OIDC_CLIENT_ID=isms-builder
OIDC_CLIENT_SECRET=local-test-secret
OIDC_REDIRECT_URI=http://localhost:3000/auth/oidc/callback
OIDC_ALLOW_INSECURE_HTTP=true
OIDC_AUTH_MAPPING='[{"claim":"groups","value":"ISMS-Admins","role":"admin","domain":"Global","functions":["ciso","admin_notify"]}]'
```

Adjust ports, issuer path, client credentials and claim names to the actual Zitadel configuration. In Docker, the same issuer must be resolvable from both the browser and the container. The HTTP exception is intended only for this local test environment.

## Tests

```bash
npm test -- tests/oidcConfig.test.js tests/oidc.test.js tests/oidcUi.test.js tests/oidcHttpSecurity.test.js tests/cookie.test.js
```

The tests use a local simulated OIDC provider and cover PKCE, state replay and browser binding, nonce, token validation, atomic email claims, complete mapping, mapping removal, account linking, MFA, response limits and session behavior. An operational test against the real Zitadel instance is still required.
