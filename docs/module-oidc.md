# OpenID Connect / Single Sign-On

ISMS Builder unterstützt einen anbieterunabhängigen OIDC-Login neben der lokalen Passwort-Anmeldung. Zitadel kann als lokaler Identity Provider verwendet werden; die Implementierung ist nicht auf Zitadel festgelegt.

## Ablauf

1. Der Browser öffnet `/auth/oidc/start`.
2. Der Server lädt die Discovery-Konfiguration und erzeugt State, Nonce, PKCE-Verifier und eine zufällige Browser-Bindung.
3. Die Browser-Bindung wird in einem host-only, `HttpOnly`-Cookie mit `SameSite=Lax` unter `/auth/oidc` gespeichert; bei HTTPS zusätzlich mit `Secure`.
4. Der Browser authentifiziert sich beim Identity Provider.
5. `/auth/oidc/callback` prüft State zusammen mit der Browser-Bindung sowie Code, PKCE, Nonce, Issuer, Audience und Signatur. Eine erfolgreich verwendete Transaktion ist Single-Use; eine falsche Browser-Bindung verbraucht sie nicht und löscht ihr Cookie nicht.
6. Ein passendes Claim-Mapping und ein verknüpftes lokales Konto werden benötigt. Bei einem bereits verknüpften Konto ohne Mapping-Treffer werden alle vorhandenen Sitzungen dieses Kontos widerrufen.
7. Der Server erstellt eine eigene lokale JWT-Session und leitet zur Anwendung weiter.

ID- und Access-Tokens des Providers werden nicht im Browser gespeichert und nicht als `sm_session` verwendet.

## Provider-Anwendung einrichten

In der OIDC-Anwendung des Providers werden benötigt:

- Authorization Code Flow
- PKCE mit S256
- exakt die Redirect URI aus `OIDC_REDIRECT_URI`, standardmäßig `https://isms.example.com/auth/oidc/callback`
- Scopes `openid profile email`
- `email` und `email_verified` für die erstmalige Kontenverknüpfung
- die rollen- und gruppenbezogenen Claims, die in `OIDC_AUTH_MAPPING` referenziert werden
- bei organisationsweiter 2FA-Pflicht passende `amr`- und/oder `acr`-Claims im ID Token

Die Claims können im ID Token oder in einer JSON-UserInfo-Antwort stehen. UserInfo-`sub` muss mit dem ID Token übereinstimmen. Protokoll- und MFA-Claims (`sub`, `iss`, `aud`, `exp`, `iat`, `nonce`, `azp`, `amr`, `acr`) werden aus dem validierten ID Token bewertet; widersprechende UserInfo-Werte werden abgelehnt. Bei anderen Claim-Konflikten hat der ID Token Vorrang. Ist UserInfo nicht abrufbar oder ungültig, werden die validierten ID-Token-Claims verwendet. Signierte JWT-UserInfo-Antworten werden nicht gesondert validiert und wie ein nicht verwendbares UserInfo behandelt.

`email` und `email_verified` müssen für die Erstverknüpfung atomar aus derselben Quelle stammen. Sind beide Felder in ID Token und UserInfo parallel vorhanden, müssen sie einschließlich ihres Vorhandenseins übereinstimmen; andernfalls wird der Login abgelehnt. So kann insbesondere kein Verifizierungsstatus aus UserInfo mit einer anderen E-Mail aus dem ID Token kombiniert werden. Ein vollständiges Paar darf auch ausschließlich aus UserInfo stammen.

## Konfiguration

| Variable | Bedeutung |
|---|---|
| `OIDC_ENABLED` | `true` aktiviert OIDC. Fehlt der Schalter oder steht er auf `false`, bleibt der Login deaktiviert. Bei `DEMO_HOSTING=true` ist OIDC immer deaktiviert. |
| `OIDC_ISSUER` | Exakter Issuer aus der Discovery-Konfiguration. |
| `OIDC_CLIENT_ID` | Client-ID der Provider-Anwendung. |
| `OIDC_CLIENT_SECRET` | Client-Secret, außer bei `OIDC_TOKEN_ENDPOINT_AUTH_METHOD=none`. |
| `OIDC_REDIRECT_URI` | Feste, öffentlich erreichbare Callback-URI; keine Ableitung aus dem Host-Header. |
| `OIDC_SCOPES` | Leerzeichenliste, muss `openid` enthalten; Standard `openid profile email`. |
| `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | `client_secret_basic`, `client_secret_post` oder `none`. |
| `OIDC_ID_TOKEN_ALGS` | Erlaubte asymmetrische Algorithmen; Standard `RS256,ES256,PS256,EdDSA`. |
| `OIDC_AUTH_MAPPING` | Geordnetes JSON-Array für die RBAC-Zuordnung; mindestens eine vollständige Regel ist erforderlich. |
| `OIDC_MFA_AMR_VALUES` | Kommagetrennte akzeptierte `amr`-Werte, zum Beispiel `otp,hwk`. |
| `OIDC_MFA_ACR_VALUES` | Kommagetrennte akzeptierte `acr`-Werte. |
| `OIDC_HTTP_TIMEOUT_MS` | Timeout für Discovery, Token, UserInfo und JWKS; Standard 10000. |
| `OIDC_TRANSACTION_TTL_SECONDS` | Gültigkeit der Login-Transaktion; Standard 600. |
| `OIDC_ALLOW_INSECURE_HTTP` | Erlaubt HTTP außerhalb der Produktion ausschließlich für Loopback-Ziele; Standard `false`. |

In der Produktion sind HTTPS und secure Cookies für Issuer, Redirect URI und sämtliche Provider-Endpunkte verpflichtend; `OIDC_ALLOW_INSECURE_HTTP` wird dort ignoriert. Außerhalb der Produktion ist HTTP nur für reservierte Loopback-Namen wie `localhost` und echte Loopback-IPs aus 127/8 oder `::1`, und nur mit `OIDC_ALLOW_INSECURE_HTTP=true` erlaubt. Hostnamen wie `127.evil.example` gelten nicht als Loopback. Jest-Tests dürfen HTTP verwenden. Hinter einem Reverse Proxy muss `TRUST_PROXY` passend konfiguriert sein, damit der HTTPS-Callback als solcher erkannt wird; andernfalls wird der Login vor Token-Austausch und Kontenänderung abgelehnt.

Discovery-, Token-, UserInfo- und JWKS-Antworten sind auf 1 MiB begrenzt; Redirects werden nicht gefolgt.

## Rollen- und Gruppen-Mapping

`OIDC_AUTH_MAPPING` ist ein JSON-Array. Die Regeln werden von oben nach unten ausgewertet; die erste passende Regel gewinnt. Ein Claim darf ein String oder ein Array von Strings sein. Der Vergleich ist case-sensitiv. Verschachtelte Pfade werden mit Punkten angegeben.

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

Für eine `.env`-Datei steht dasselbe Array in einer einzigen, einfach zitierten Zeile:

```dotenv
OIDC_AUTH_MAPPING='[{"claim":"groups","value":"ISMS-Admins","role":"admin","domain":"Global","functions":["ciso","admin_notify"]},{"claim":"realm_access.roles","value":"isms-editor","role":"editor","domain":"IT","functions":["qmb"]}]'
```

### Zitadel: native Rollen ohne Action

Zitadel kann Rollen als Objekt statt als String-Array liefern. Nach Aktivierung von **Return user roles during authentication** lässt sich der vorhandene Pfad direkt adressieren; eine `flatRoles`-Action ist dafür nicht erforderlich. Beispiel mit Platzhaltern:

```dotenv
OIDC_AUTH_MAPPING='[{"claim":"urn:zitadel:iam:org:project:<PROJECT_ID>:roles.<ROLE_KEY>.<ORG_ID>","value":"<ORG_DOMAIN>","role":"admin","domain":"Global","functions":["ciso","admin_notify"]}]'
```

Der Pfad liest den Projekt-Rollen-Claim, dann den Rollenschlüssel und anschließend die Organisations-ID. `value` ist die zugehörige Organisationsdomain. So bleibt die Zuordnung auf Projekt, Rolle und Organisation begrenzt.

Jede Regel muss das vollständige Tupel `role`, `domain` und `functions` enthalten; `functions` darf ein leeres Array sein. Bei jeder Anmeldung ersetzen diese drei Werte die bisherigen entsprechenden RBAC-Werte vollständig. Es gibt keine Vererbung oder Übernahme nicht konfigurierter lokaler Rechte. Ohne passende Regel wird der Login abgelehnt; bei einem bereits verknüpften Konto werden dabei alle bestehenden Sitzungen widerrufen und das Session-Cookie gelöscht. Andere Autorisierungsänderungen widerrufen ebenfalls vorhandene Sitzungen des Benutzers.

`sections` ist nicht Teil des OIDC-Mappings und wird bei Regeln abgelehnt. Das vorhandene lokale Feld bleibt bei OIDC-Anmeldungen unverändert. Es ist derzeit ein lokales Profil-/Administrationsfeld und **keine serverseitig durchgesetzte Zugriffsbeschränkung**. Maßgeblich sind die Rollen-, Domain- und Funktionsprüfungen der Anwendung.

Zulässige Rollen entsprechen `ROLE_RANK` in `server/auth.js`: `reader`, `revision`, `editor`, `dept_head`, `qmb`, `contentowner`, `auditor` und `admin`. Zulässige Funktionen sind `ciso`, `dso`, `qmb`, `bcm_manager`, `dept_head`, `auditor`, `admin_notify` und `revision`.

## Lokale Konten verknüpfen

- Ist `(issuer, sub)` bereits verknüpft, wird dieses lokale Konto verwendet.
- Bei der ersten Anmeldung muss `email_verified` boolesch `true` sein und genau ein lokales Konto mit dieser E-Mail existieren.
- Mehrdeutige E-Mail-Treffer, unbekannte Benutzer, doppelte Identitätsverknüpfungen und Konflikte mit einer bereits anderen verknüpften Identität werden abgelehnt.
- Es gibt derzeit keine Auto-Provisionierung unbekannter Benutzer.
- Die lokale Passwort-Anmeldung bleibt bestehen. Eine lokale Passwort-Wechselpflicht wird nur auf lokale Passwort-Sessions angewendet.
- Ein Administrator kann aktuelle Verknüpfungen über `DELETE /admin/users/:username/oidc` entfernen. Dadurch werden die vorhandenen Sitzungen des Benutzers widerrufen. Eine spätere Anmeldung mit derselben verifizierten E-Mail kann eine neue Verknüpfung automatisch herstellen; der Endpunkt ist keine dauerhafte OIDC-Sperre.
- Produktions-Reset und Demo-Passwortwartung entfernen OIDC-Verknüpfungen ebenfalls.

## MFA und Sitzungen

Nach einem OIDC-Login fragt ISMS Builder nicht zusätzlich nach einem lokalen TOTP-Code. Der Provider ist für MFA verantwortlich. Ist `require2FA` in der Organisation aktiviert, muss mindestens eine MFA-Prüfung über `OIDC_MFA_AMR_VALUES` oder `OIDC_MFA_ACR_VALUES` konfiguriert sein; sind beide konfiguriert, müssen beide passen. Andernfalls wird der Login abgelehnt.

Die lokale Session enthält `authSource: "oidc"` und ein sitzungsspezifisches `mfaVerified`. Dieses Flag ist nur `true`, wenn die konfigurierten Provider-MFA-Prüfungen bestanden wurden; nicht jeder OIDC-Login gilt automatisch als MFA-verifiziert.

Das OIDC-Session-Cookie verwendet `HttpOnly` und `SameSite=Lax`, damit es beim Top-Level-Return vom Provider und beim sofortigen Folge-Redirect mitgesendet wird; bei HTTPS kommt `Secure` hinzu. Die lokale Passwort-Anmeldung verwendet weiterhin `SameSite=Strict`.

Zum Einschalten der organisationsweiten 2FA-Pflicht über `PUT /admin/security` zählt bei einer OIDC-Session ausschließlich dieses `mfaVerified`; ein lokal hinterlegtes TOTP-Secret ersetzt den Provider-Nachweis nicht. Das Request-Feld `require2FA` muss ein boolescher Wert sein. Andere JSON-Typen werden vor der MFA-Prüfung und ohne Speicheränderung mit `400 INVALID_REQUIRE_2FA` abgelehnt.

Die lokale Abmeldung widerruft die lokale Session. Ein Logout oder eine Sperrung beim Provider beendet vorhandene lokale JWTs nicht automatisch. Auch das nachträgliche Entfernen einer Verknüpfung oder ein Reset macht einen bereits begonnenen Callback nicht über eine Revocation-Epoche ungültig. Der Transaktionsspeicher ist prozesslokal, auf 1000 Einträge begrenzt und Single-Use; ein Deployment mit mehreren Application-Replikas erfordert vorab einen gemeinsamen Transaktionsspeicher. Rate-Limiting für OIDC-Start und Callback ist derzeit nicht implementiert.

## Lokale Zitadel-Testinstanz

Für eine lokale Testinstallation können Issuer und Redirect URI beispielsweise so lauten:

```dotenv
OIDC_ENABLED=true
OIDC_ISSUER=http://localhost:8080
OIDC_CLIENT_ID=isms-builder
OIDC_CLIENT_SECRET=lokal-test-secret
OIDC_REDIRECT_URI=http://localhost:3000/auth/oidc/callback
OIDC_ALLOW_INSECURE_HTTP=true
OIDC_AUTH_MAPPING='[{"claim":"groups","value":"ISMS-Admins","role":"admin","domain":"Global","functions":["ciso","admin_notify"]}]'
```

Port, Issuer-Pfad, Client-Zugang und Claim-Namen müssen an die tatsächliche Zitadel-Konfiguration angepasst werden. Unter Docker muss derselbe Issuer sowohl vom Browser als auch vom Container erreichbar sein. Die HTTP-Ausnahme ist ausschließlich für diese lokale Testumgebung gedacht.

## Tests

```bash
npm test -- tests/oidcConfig.test.js tests/oidc.test.js tests/oidcUi.test.js tests/oidcHttpSecurity.test.js tests/cookie.test.js
```

Die Tests verwenden einen lokalen simulierten OIDC-Provider und decken PKCE, State-Replay und Browser-Bindung, Nonce, Tokenprüfung, atomare E-Mail-Claims, vollständiges Mapping, Mapping-Entzug, Kontenverknüpfung, MFA, Antwortlimits und Session-Verhalten ab. Ein Test gegen die echte Zitadel-Instanz bleibt als operativer Schritt erforderlich.
