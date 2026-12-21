# OWPD Full Codebase Snapshot


---
## File: `.github/workflows/release.yml`
```yml
name: Release, Changelog & Store Deploy

on:
  workflow_dispatch:
    inputs:
      version:
        description: 'Versionsnummer ohne "v" (z. B. 0.5.10-beta oder 1.1.0)'
        required: true
        type: string
      publish_chrome:
        description: 'Auch im Chrome Web Store veröffentlichen?'
        required: false
        default: false
        type: boolean

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    env:
      CHROME_CLIENT_ID: ${{ secrets.CHROME_CLIENT_ID }}

    steps:
      - name: Checkout repository
        uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
        with:
          fetch-depth: 0

      - name: Validate version input
        env:
          INPUT_VERSION: ${{ inputs.version }}
        run: |
          if [[ ! "${INPUT_VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]; then
            echo "Fehler: Ungültige Versionsnummer '${INPUT_VERSION}'. Erwartet wird z. B. 0.5.10-beta oder 1.1.0"
            exit 1
          fi

      - name: Extract versions, read manual CHANGELOG.md & sync changelog.json
        id: meta
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          INPUT_VERSION: ${{ inputs.version }}
        run: |
          python3 << 'EOF'
          import os, re, json, pathlib, sys
          from datetime import date

          full_ver = os.environ["INPUT_VERSION"].lstrip("v")
          tag = f"v{full_ver}"
          base_part = full_ver.split("-")[0]
          parts = (base_part.split(".") + ["0", "0", "0"])[:3]
          major, minor, patch = int(parts[0]), int(parts[1]), int(parts[2])

          manifest_ver = f"{major}.{minor}.{patch}"
          today = date.today().isoformat()
          is_prerelease = "-" in full_ver

          # 1. Manuellen Abschnitt ## [X.Y.Z] aus CHANGELOG.md lesen
          md_path = pathlib.Path("CHANGELOG.md")
          if not md_path.exists():
              print(f"Fehler: CHANGELOG.md existiert nicht. Bitte lege zuerst '## [{full_ver}] - {today}' an.", file=sys.stderr)
              sys.exit(1)

          md_content = md_path.read_text(encoding="utf-8")
          header_pattern = re.compile(
              rf"^##\s*\[?{re.escape(full_ver)}\]?(?:\s*-\s*([^\n]+))?\s*$",
              re.MULTILINE
          )
          match = header_pattern.search(md_content)
          if not match:
              print(
                  f"Fehler: Kein Abschnitt '## [{full_ver}]' in CHANGELOG.md gefunden!\n"
                  f"Bitte füge deinen gewünschten Changelog-Block für {full_ver} vor dem Release in CHANGELOG.md ein.",
                  file=sys.stderr
              )
              sys.exit(1)

          entry_date = (match.group(1) or "").strip() or today
          section_start = match.end()
          next_header = re.search(r"^##\s+", md_content[section_start:], re.MULTILINE)
          section_body = (
              md_content[section_start : section_start + next_header.start()]
              if next_header
              else md_content[section_start:]
          ).strip()

          if not section_body:
              print(f"Fehler: Der Abschnitt '## [{full_ver}]' in CHANGELOG.md ist leer.", file=sys.stderr)
              sys.exit(1)

          # Einträge für changelog.json parsen (- Added: ..., - Improved: ..., - Fixed: ...)
          added, improved, fixed = [], [], []
          for raw_line in section_body.splitlines():
              line = raw_line.strip()
              if not line or line.startswith("###"):
                  continue
              bullet = re.sub(r"^[-*]\s+", "", line)
              if re.match(r"^Added:\s*", bullet, re.I):
                  added.append(re.sub(r"^Added:\s*", "", bullet, flags=re.I))
              elif re.match(r"^Fixed:\s*", bullet, re.I):
                  fixed.append(re.sub(r"^Fixed:\s*", "", bullet, flags=re.I))
              elif re.match(r"^Improved:\s*", bullet, re.I):
                  improved.append(re.sub(r"^Improved:\s*", "", bullet, flags=re.I))
              else:
                  improved.append(bullet)

          # 2. changelog.json aus deinem manuellen CHANGELOG.md-Block synchronisieren
          json_path = pathlib.Path("changelog.json")
          entries = json.loads(json_path.read_text(encoding="utf-8")) if json_path.exists() else []
          entries = [e for e in entries if e.get("version") != full_ver]
          entries.insert(0, {
              "version": full_ver,
              "date": entry_date,
              "prerelease": is_prerelease,
              "changes": {
                  "added": added,
                  "improved": improved,
                  "fixed": fixed
              }
          })
          json_path.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

          release_notes = f"## [{full_ver}] - {entry_date}\n\n{section_body}"

          # 3. Versionen in PHP, JS, CSS, HTML, messages.json & manifest.json aktualisieren
          for ext in ("*.php", "*.js", "*.css", "*.html"):
              for path in pathlib.Path(".").rglob(ext):
                  if "plugin-update-checker" in path.parts:
                      continue
                  content = path.read_text(encoding="utf-8")
                  updated = re.sub(r"(^\s*\*\s*Version:\s*).*$", rf"\g<1>{full_ver}", content, flags=re.MULTILINE)
                  if path.suffix == ".php":
                      updated = re.sub(
                          r"(define\(\s*'OWPD_VERSION'\s*,\s*')[^']+('\s*\)\s*;)",
                          rf"\g<1>{full_ver}\g<2>",
                          updated
                      )
                  if updated != content:
                      path.write_text(updated, encoding="utf-8")

          locales_dir = pathlib.Path("extension/_locales")
          if locales_dir.exists():
              for msg_path in locales_dir.rglob("messages.json"):
                  raw_text = msg_path.read_text(encoding="utf-8")
                  clean_text = re.sub(r"^\s*/\*[\s\S]*?\*/\s*", "", raw_text)
                  data = json.loads(clean_text)
                  if "_meta" in data and isinstance(data["_meta"], dict):
                      data["_meta"]["message"] = re.sub(
                          r"(Version:\s*)[^|\"']+",
                          rf"\g<1>{full_ver} ",
                          data["_meta"]["message"]
                      ).strip()
                  msg_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

          manifest_path = pathlib.Path("extension/manifest.json")
          if manifest_path.exists():
              data = json.loads(manifest_path.read_text(encoding="utf-8"))
              data["version"] = manifest_ver
              data["version_name"] = full_ver
              manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

          pathlib.Path("/tmp/release_notes.md").write_text(release_notes, encoding="utf-8")
          with open(os.environ["GITHUB_OUTPUT"], "a") as f:
              f.write(f"tag={tag}\n")
              f.write(f"full_version={full_ver}\n")
              f.write(f"manifest_version={manifest_ver}\n")
          EOF

      - name: Commit bumped versions, changelog.json & push Tag
        env:
          FULL_VERSION: ${{ steps.meta.outputs.full_version }}
          RELEASE_TAG: ${{ steps.meta.outputs.tag }}
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          if [[ -n $(git status -s) ]]; then
            git add .
            git commit -m "chore(release): bump version to ${FULL_VERSION}"
          fi
          git tag -f "${RELEASE_TAG}"
          git push origin HEAD:main
          git push origin "${RELEASE_TAG}" --force

      - name: Package Extension & Companion ZIPs
        env:
          FULL_VERSION: ${{ steps.meta.outputs.full_version }}
        run: |
          rm -rf dist build
          mkdir -p dist build/owpd-companion

          # 1. Chrome Extension ZIP
          (cd extension && zip -r "../dist/owpd-extension-${FULL_VERSION}.zip" .)

          # 2. Companion Plugin vorbereiten (Top-Level-Ordner zwingend "owpd-companion/")
          cp -r companion-plugin/. build/owpd-companion/
          rm -rf build/owpd-companion/.git build/owpd-companion/.DS_Store

          # Fester Asset-Name für den WordPress Auto-Updater + versionierte Kopie fürs Release-Archiv
          (cd build && zip -r "../dist/owpd-companion.zip" owpd-companion)
          cp "dist/owpd-companion.zip" "dist/owpd-companion-${FULL_VERSION}.zip"

          # Struktur verifizieren
          unzip -l "dist/owpd-companion.zip"

      - name: Create GitHub Release with Changelog & ZIPs
        uses: softprops/action-gh-release@v2 # v2.6.1
        with:
          tag_name: ${{ steps.meta.outputs.tag }}
          name: "OWPD ${{ steps.meta.outputs.full_version }}"
          body_path: /tmp/release_notes.md
          prerelease: ${{ contains(steps.meta.outputs.full_version, '-') }}
          files: dist/*.zip

      - name: Publish to Chrome Web Store (API v2)
        if: ${{ inputs.publish_chrome && env.CHROME_CLIENT_ID != '' }}
        env:
          CHROME_PUBLISHER_ID: ${{ secrets.CHROME_PUBLISHER_ID }}
          CHROME_EXTENSION_ID: ${{ secrets.CHROME_EXTENSION_ID }}
          CHROME_CLIENT_ID: ${{ secrets.CHROME_CLIENT_ID }}
          CHROME_CLIENT_SECRET: ${{ secrets.CHROME_CLIENT_SECRET }}
          CHROME_REFRESH_TOKEN: ${{ secrets.CHROME_REFRESH_TOKEN }}
          FULL_VERSION: ${{ steps.meta.outputs.full_version }}
        run: |
          set -e
          ZIP_FILE="dist/owpd-extension-${FULL_VERSION}.zip"
          ACCESS_TOKEN=$(curl -s -X POST "https://oauth2.googleapis.com/token" \
            -d "client_id=${CHROME_CLIENT_ID}" \
            -d "client_secret=${CHROME_CLIENT_SECRET}" \
            -d "refresh_token=${CHROME_REFRESH_TOKEN}" \
            -d "grant_type=refresh_token" | jq -r '.access_token')

          if [ -z "$ACCESS_TOKEN" ] || [ "$ACCESS_TOKEN" = "null" ]; then
            echo "Fehler beim Abrufen des Google OAuth Access Tokens"
            exit 1
          fi

          UPLOAD_RES=$(curl -s -X POST \
            -H "Authorization: Bearer ${ACCESS_TOKEN}" \
            -H "Content-Type: application/zip" \
            --data-binary "@${ZIP_FILE}" \
            "https://chromewebstore.googleapis.com/upload/v2/publishers/${CHROME_PUBLISHER_ID}/items/${CHROME_EXTENSION_ID}:upload")
          echo "Upload Response: $UPLOAD_RES"

          if echo "$UPLOAD_RES" | jq -e '.error != null' >/dev/null; then
            echo "Chrome Web Store Upload-Fehler!"
            exit 1
          fi

          UPLOAD_STATE=$(echo "$UPLOAD_RES" | jq -r '.uploadState // empty')
          if [ "$UPLOAD_STATE" = "FAILED" ]; then
            echo "Chrome Web Store Upload fehlgeschlagen!"
            exit 1
          fi

          PUBLISH_RES=$(curl -s -X POST \
            -H "Authorization: Bearer ${ACCESS_TOKEN}" \
            -H "Content-Type: application/json" \
            -d '{}' \
            "https://chromewebstore.googleapis.com/v2/publishers/${CHROME_PUBLISHER_ID}/items/${CHROME_EXTENSION_ID}:publish")
          echo "Publish Response: $PUBLISH_RES"

```


---
## File: `.github/workflows/sync-bundle.yml`
```yml
name: Build Codebase Bundle

on:
  push:
    branches:
      - main
      - dev
  workflow_dispatch:

permissions:
  contents: write

jobs:
  bundle:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout branch
        uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2

      - name: Build OWPD_FULL_CODE.md (Code Only)
        run: |
          python3 << 'EOF'
          import pathlib

          out = ["# OWPD Full Codebase Snapshot\n"]
          include_ext = {".js", ".php", ".css", ".html", ".json", ".yml", ".yaml"}
          skip_dirs = {".git", "icons", "plugin-update-checker", "node_modules", "dist", "build"}
          skip_files = {"changelog.json"}

          for path in sorted(pathlib.Path(".").rglob("*")):
              if not path.is_file():
                  continue
              if any(part in skip_dirs for part in path.parts):
                  continue
              if path.name.lower() in skip_files:
                  continue
              if path.suffix.lower() not in include_ext:
                  continue
              content = path.read_text(encoding="utf-8", errors="replace")
              lang = path.suffix.lstrip(".")
              out.append(f"\n---\n## File: `{path.as_posix()}`\n```{lang}\n{content}\n```\n")

          pathlib.Path("/tmp/OWPD_FULL_CODE.md").write_text("\n".join(out), encoding="utf-8")
          print(f"Bundled {len(out)-1} code files")
          EOF

      - name: Push bundle to code-bundle branch
        run: |
          git checkout --orphan code-bundle
          git rm -rf .
          cp /tmp/OWPD_FULL_CODE.md OWPD_FULL_CODE.md
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add OWPD_FULL_CODE.md
          git commit -m "chore: update codebase bundle"
          git push origin code-bundle --force

```


---
## File: `companion-plugin/includes/auth.php`
```php
<?php
/**
 * OWPD Companion - Authentication & CORS Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

$GLOBALS['owpd_authenticated_via_header'] = false;
$GLOBALS['owpd_auth_failure_recorded']    = false;

/**
 * Prüft, ob der aktuelle Request tatsächlich an einen OWPD REST-Endpoint gerichtet ist.
 */
function owpd_is_owpd_rest_request() {
	if ( ! defined( 'REST_REQUEST' ) || ! REST_REQUEST ) {
		return false;
	}

	$request_uri = $_SERVER['REQUEST_URI'] ?? '';
	$path        = (string) parse_url( $request_uri, PHP_URL_PATH );
	$rest_prefix = '/' . trim( rest_get_url_prefix(), '/' ) . '/owpd/v1';

	if ( strpos( $path, $rest_prefix ) !== false ) {
		return true;
	}

	// Fallback für Permalink-freie ?rest_route=/owpd/v1/... Aufrufe
	if ( isset( $_GET['rest_route'] ) && is_string( $_GET['rest_route'] ) ) {
		$route = '/' . ltrim( wp_unslash( $_GET['rest_route'] ), '/' );
		return strpos( $route, '/owpd/v1' ) === 0;
	}

	return false;
}

/**
 * Prüft, ob ein Origin zu einer Browser-Extension (Chrome/Edge/Firefox) gehört
 * und sendet valide CORS-Header (WordPress' esc_url_raw() filtert chrome-extension:// sonst zu '' heraus).
 */
function owpd_maybe_send_cors_headers() {
	$origin = isset( $_SERVER['HTTP_ORIGIN'] ) ? trim( (string) $_SERVER['HTTP_ORIGIN'] ) : '';
	if ( preg_match( '/^(chrome-extension|moz-extension):\/\/[a-zA-Z0-9_-]+$/', $origin ) ) {
		header( 'Access-Control-Allow-Origin: ' . $origin );
		header( 'Access-Control-Allow-Credentials: true' );
		header( 'Access-Control-Allow-Methods: GET, POST, OPTIONS' );
		header( 'Access-Control-Allow-Headers: Authorization, X-OWPD-Authorization, Content-Type, Accept, Range' );
		header( 'Vary: Origin', false );
	}
}

/**
 * Preflight (OPTIONS) für OWPD-Endpoints frühzeitig mit validen CORS-Headern beantworten.
 */
add_action( 'init', function () {
	if ( 'OPTIONS' !== ( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
		return;
	}

	$request_uri = $_SERVER['REQUEST_URI'] ?? '';
	if ( false === strpos( $request_uri, '/owpd/v1' ) && false === strpos( $request_uri, 'rest_route=/owpd/v1' ) ) {
		return;
	}

	owpd_maybe_send_cors_headers();
	status_header( 204 );
	exit;
}, 1 );

/**
 * Ermittelt die Client-IP sicher (standardmäßig REMOTE_ADDR, konfigurierbar für Reverse-Proxies).
 */
function owpd_auth_get_client_ip() {
	$remote_addr = isset( $_SERVER['REMOTE_ADDR'] ) ? trim( (string) $_SERVER['REMOTE_ADDR'] ) : 'unknown';

	/**
	 * Erlaubt Seitenbetreibern hinter Reverse-Proxies (Cloudflare, Nginx, Load Balancer),
	 * eigene Proxy-Logik oder vertrauenswürdige Proxy-IPs zu definieren.
	 */
	$trusted_proxies = apply_filters( 'owpd_auth_trusted_proxies', array() );
	$client_ip       = $remote_addr;

	if ( ! empty( $trusted_proxies ) && in_array( $remote_addr, (array) $trusted_proxies, true ) ) {
		foreach ( array( 'HTTP_CF_CONNECTING_IP', 'HTTP_X_REAL_IP', 'HTTP_X_FORWARDED_FOR' ) as $header ) {
			if ( ! empty( $_SERVER[ $header ] ) ) {
				$raw_list  = explode( ',', (string) $_SERVER[ $header ] );
				$candidate = trim( $raw_list[0] );
				if ( filter_var( $candidate, FILTER_VALIDATE_IP ) ) {
					$client_ip = $candidate;
					break;
				}
			}
		}
	}

	return (string) apply_filters( 'owpd_auth_client_ip', $client_ip, $remote_addr );
}

/**
 * Erzeugt den Rate-Limit-Key auf Basis von Client-IP + normalisiertem Benutzernamen.
 */
function owpd_auth_rate_limit_key( $username = '' ) {
	$ip        = owpd_auth_get_client_ip();
	$user_norm = strtolower( trim( (string) $username ) );
	return 'owpd_auth_fail_' . md5( $ip . '|' . $user_norm );
}

/**
 * Prüft das Rate-Limit für fehlgeschlagene Auth-Versuche (max. 10 in 5 Min. pro IP + Username).
 */
function owpd_auth_is_rate_limited( $username = '' ) {
	$key = owpd_auth_rate_limit_key( $username );
	return (int) get_transient( $key ) >= 10;
}

/**
 * Zählt einen fehlgeschlagenen Auth-Versuch maximal 1× pro HTTP-Request.
 */
function owpd_auth_record_failure( $username = '' ) {
	if ( ! empty( $GLOBALS['owpd_auth_failure_recorded'] ) ) {
		return;
	}
	$GLOBALS['owpd_auth_failure_recorded'] = true;

	$key   = owpd_auth_rate_limit_key( $username );
	$count = (int) get_transient( $key );
	set_transient( $key, $count + 1, 5 * MINUTE_IN_SECONDS );
}

function owpd_auth_clear_failures( $username = '' ) {
	$key = owpd_auth_rate_limit_key( $username );
	delete_transient( $key );
}

/**
 * Dekodiert Basic-Auth-Credentials aus dem Header und löst E-Mail-Logins auf.
 *
 * @return array{username: string, raw_username: string, password: string}|null
 */
function owpd_auth_parse_basic_header( $auth_header ) {
	if ( empty( $auth_header ) || stripos( $auth_header, 'Basic ' ) !== 0 ) {
		return null;
	}

	$decoded = base64_decode( substr( $auth_header, 6 ), true );
	if ( ! $decoded || strpos( $decoded, ':' ) === false ) {
		return null;
	}

	list( $raw_username, $password ) = explode( ':', $decoded, 2 );
	$password = preg_replace( '/\s+/', '', $password );
	$username = $raw_username;

	if ( is_email( $username ) ) {
		$user_obj = get_user_by( 'email', $username );
		if ( $user_obj instanceof WP_User ) {
			$username = $user_obj->user_login;
		}
	}

	return array(
		'username'     => $username,
		'raw_username' => $raw_username,
		'password'     => $password,
	);
}

/**
 * Authentifizierung über X-OWPD-Authorization (Priorität 5, vor WP-Standard-Auth),
 * damit Webserver/Proxies (PHP-FPM/FastCGI/Nginx) den Header nicht verwerfen können.
 */
function owpd_determine_current_user( $user_id ) {
	if ( ! empty( $user_id ) ) {
		return $user_id;
	}

	if ( ! owpd_is_owpd_rest_request() ) {
		return $user_id;
	}

	$auth_header = $_SERVER['HTTP_X_OWPD_AUTHORIZATION']
		?? $_SERVER['HTTP_AUTHORIZATION']
		?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
		?? '';

	$creds = owpd_auth_parse_basic_header( $auth_header );
	if ( $creds === null ) {
		return $user_id;
	}

	if ( owpd_auth_is_rate_limited( $creds['raw_username'] ) || owpd_auth_is_rate_limited( $creds['username'] ) ) {
		return $user_id;
	}

	remove_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );
	$user = wp_authenticate_application_password( null, $creds['username'], $creds['password'] );
	add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

	if ( $user instanceof WP_User ) {
		owpd_auth_clear_failures( $creds['raw_username'] );
		owpd_auth_clear_failures( $creds['username'] );
		$GLOBALS['owpd_authenticated_via_header'] = true;
		return $user->ID;
	}

	owpd_auth_record_failure( $creds['raw_username'] );
	return $user_id;
}
add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

/**
 * Verhindert, dass nachgelagerte Core- oder Security-Plugin-Filter einen
 * bereits über X-OWPD-Authorization verifizierten Request nachträglich auf 401 setzen.
 */
add_filter( 'rest_authentication_errors', function ( $result ) {
	if ( ! empty( $GLOBALS['owpd_authenticated_via_header'] ) ) {
		return true;
	}
	return $result;
}, 99 );

/**
 * CORS-Header für Chrome/Edge Extension Requests freigeben.
 */
add_filter( 'rest_allowed_cors_headers', function ( $allow_headers ) {
	$allow_headers[] = 'Authorization';
	$allow_headers[] = 'X-OWPD-Authorization';
	return $allow_headers;
} );

add_filter( 'rest_pre_serve_request', function ( $served, $result, $request, $server ) {
	if ( owpd_is_owpd_rest_request() ) {
		owpd_maybe_send_cors_headers();
	}
	return $served;
}, 10, 4 );

/**
 * Zentrale Berechtigungsprüfung für OWPD REST-Endpoints.
 *
 * @param WP_REST_Request|null $request
 * @param bool                 $require_super_admin Auf Multisite is_super_admin() erzwingen.
 * @return true|WP_Error
 */
function owpd_check_admin_permission( ?WP_REST_Request $request = null, $require_super_admin = false ) {
	// 1. Bereits über Cookie oder determine_current_user eingeloggt (kein 429 für Cookie-Sessions)
	if ( is_user_logged_in() ) {
		if ( $require_super_admin && is_multisite() && ! is_super_admin() ) {
			return new WP_Error( 'owpd_no_capability', 'Network Super Admin privileges required.', array( 'status' => 403 ) );
		}
		if ( ! current_user_can( 'manage_options' ) ) {
			return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
		}
		return true;
	}

	// 2. Fallback: Header direkt aus dem WP_REST_Request-Objekt oder $_SERVER auslesen
	$auth_header = '';
	if ( $request instanceof WP_REST_Request ) {
		$auth_header = $request->get_header( 'x_owpd_authorization' );
		if ( empty( $auth_header ) ) {
			$auth_header = $request->get_header( 'authorization' );
		}
	}

	if ( empty( $auth_header ) ) {
		$auth_header = $_SERVER['HTTP_X_OWPD_AUTHORIZATION']
			?? $_SERVER['HTTP_AUTHORIZATION']
			?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
			?? '';
	}

	if ( empty( $auth_header ) || stripos( $auth_header, 'Basic ' ) !== 0 ) {
		return new WP_Error( 'owpd_missing_auth', 'Authentication required.', array( 'status' => 401 ) );
	}

	$creds = owpd_auth_parse_basic_header( $auth_header );
	if ( $creds === null ) {
		return new WP_Error( 'owpd_invalid_header', 'Authorization header could not be decoded.', array( 'status' => 401 ) );
	}

	if ( owpd_auth_is_rate_limited( $creds['raw_username'] ) || owpd_auth_is_rate_limited( $creds['username'] ) ) {
		return new WP_Error( 'owpd_rate_limited', 'Too many failed authentication attempts. Please try again later.', array( 'status' => 429 ) );
	}

	$user = wp_authenticate_application_password( null, $creds['username'], $creds['password'] );

	if ( is_wp_error( $user ) || ! ( $user instanceof WP_User ) ) {
		owpd_auth_record_failure( $creds['raw_username'] );
		return new WP_Error( 'owpd_auth_failed', 'Authentication failed.', array( 'status' => 401 ) );
	}

	owpd_auth_clear_failures( $creds['raw_username'] );
	owpd_auth_clear_failures( $creds['username'] );
	wp_set_current_user( $user->ID );

	if ( $require_super_admin && is_multisite() && ! is_super_admin( $user->ID ) ) {
		return new WP_Error( 'owpd_no_capability', 'Network Super Admin privileges required.', array( 'status' => 403 ) );
	}

	if ( ! current_user_can( 'manage_options' ) ) {
		return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
	}

	return true;
}

/**
 * Berechtigungsprüfung für systemweite Operationen (File Manager, DB-Dump auf Multisite).
 */
function owpd_check_super_admin_permission( ?WP_REST_Request $request = null ) {
	return owpd_check_admin_permission( $request, true );
}

```


---
## File: `companion-plugin/includes/backup.php`
```php
<?php
/**
 * OWPD Companion – Backup Module (Database .sql.gz & Chunked Files .zip)
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Berechtigungsprüfung für Backups (Multisite: Super-Admin erforderlich).
 */
function owpd_backup_permission_callback( ?WP_REST_Request $request = null ) {
	if ( function_exists( 'owpd_check_super_admin_permission' ) ) {
		return owpd_check_super_admin_permission( $request );
	}
	if ( function_exists( 'owpd_check_admin_permission' ) ) {
		return owpd_check_admin_permission( $request, true );
	}
	if ( is_multisite() && ! is_super_admin() ) {
		return new WP_Error( 'owpd_no_capability', 'Network Super Admin privileges required.', array( 'status' => 403 ) );
	}
	return current_user_can( 'manage_options' );
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/backup/db', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_db',
		'permission_callback' => 'owpd_backup_permission_callback',
	) );

	register_rest_route( 'owpd/v1', '/backup/files/init', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_files_init',
		'permission_callback' => 'owpd_backup_permission_callback',
	) );

	register_rest_route( 'owpd/v1', '/backup/files/step', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_files_step',
		'permission_callback' => 'owpd_backup_permission_callback',
	) );

	register_rest_route( 'owpd/v1', '/backup/download', array(
		'methods'             => 'GET',
		'callback'            => 'owpd_rest_backup_download',
		'permission_callback' => 'owpd_backup_permission_callback',
	) );

	register_rest_route( 'owpd/v1', '/backup/cleanup', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_cleanup',
		'permission_callback' => 'owpd_backup_permission_callback',
	) );
} );

/**
 * Download-Header für Cross-Origin-Requests der Browser-Extension freigeben.
 */
add_filter( 'rest_exposed_cors_headers', function ( $expose_headers ) {
	$expose_headers[] = 'Content-Length';
	$expose_headers[] = 'Content-Range';
	$expose_headers[] = 'Accept-Ranges';
	$expose_headers[] = 'X-OWPD-File-Size';
	return array_values( array_unique( $expose_headers ) );
} );

/**
 * Registriert einen Shutdown-Handler für OWPD-Backup-Requests, damit auch Fatal Errors
 * als lesbares JSON statt einer leeren 500-HTML-Seite zurückkommen.
 */
function owpd_backup_register_fatal_guard() {
	static $registered = false;
	if ( $registered ) {
		return;
	}
	$registered = true;

	register_shutdown_function( function () {
		$err = error_get_last();
		if ( ! $err ) {
			return;
		}
		$fatal_types = array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR );
		if ( in_array( $err['type'], $fatal_types, true ) && ! headers_sent() ) {
			http_response_code( 500 );
			header( 'Content-Type: application/json; charset=utf-8' );
			echo wp_json_encode( array(
				'ok'      => false,
				'message' => sprintf(
					'PHP Fatal Error: %s in %s:%d',
					$err['message'],
					basename( $err['file'] ),
					$err['line']
				),
			) );
		}
	} );
}

/**
 * Liefert ein zuverlässiges, geschütztes Backup-Verzeichnis unter wp-content/uploads/owpd-backups/
 * und bereinigt optional alte temporäre Dateien (> 30 Minuten).
 *
 * @param bool $run_gc Garbage Collection ausführen (nur bei init/db sinnvoll, nicht bei jedem Step).
 */
function owpd_backup_get_dir( $run_gc = false ) {
	$uploads = wp_upload_dir();
	$dir     = trailingslashit( $uploads['basedir'] ) . 'owpd-backups';

	if ( ! file_exists( $dir ) ) {
		wp_mkdir_p( $dir );
	}

	$htaccess = $dir . '/.htaccess';
	$rules    = "<IfModule mod_authz_core.c>\n\tRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n\tOrder deny,allow\n\tDeny from all\n</IfModule>\n";
	if ( ! file_exists( $htaccess ) || strpos( (string) @file_get_contents( $htaccess ), 'Require all denied' ) === false ) {
		@file_put_contents( $htaccess, $rules );
	}

	$index = $dir . '/index.php';
	if ( ! file_exists( $index ) ) {
		@file_put_contents( $index, "<?php // Silence is golden.\n" );
	}

	if ( $run_gc ) {
		$cutoff = time() - 1800;
		foreach ( glob( $dir . '/owpd-*' ) ?: array() as $old_file ) {
			// File-Manager-Backups haben eine eigene 24h-GC in filemanager.php
			if ( strpos( basename( $old_file ), 'owpd-fm-bak-' ) === 0 ) {
				continue;
			}
			if ( is_file( $old_file ) && @filemtime( $old_file ) < $cutoff ) {
				@unlink( $old_file );
			}
		}
	}

	return $dir;
}

/**
 * Erzeugt einen sauberen, URL-sicheren Host-Slug (ohne Punkte).
 */
function owpd_backup_site_slug() {
	$host = parse_url( home_url(), PHP_URL_HOST ) ?: 'site';
	$slug = preg_replace( '/[^a-zA-Z0-9_-]+/', '-', $host );
	return trim( $slug, '-' ) ?: 'site';
}

/**
 * Ermittelt für eine Tabelle einen einzelnen numerischen Primary Key für schnelle Keyset-Paginierung
 * sowie Spaltentypen für sicheres Escaping.
 */
function owpd_backup_inspect_table( $escaped_table ) {
	global $wpdb;

	$columns_info = $wpdb->get_results( "SHOW COLUMNS FROM `{$escaped_table}`", ARRAY_A );
	$pk_cols      = array();
	$int_cols     = array();
	$blob_cols    = array();

	if ( is_array( $columns_info ) ) {
		foreach ( $columns_info as $col ) {
			$field = $col['Field'];
			$type  = strtolower( (string) $col['Type'] );

			if ( ( $col['Key'] ?? '' ) === 'PRI' ) {
				$pk_cols[] = $field;
			}
			if ( preg_match( '/^(tinyint|smallint|mediumint|int|bigint)\b/', $type ) ) {
				$int_cols[ $field ] = true;
			}
			if ( preg_match( '/(blob|binary|varbinary)\b/', $type ) ) {
				$blob_cols[ $field ] = true;
			}
		}
	}

	$single_int_pk = ( count( $pk_cols ) === 1 && isset( $int_cols[ $pk_cols[0] ] ) ) ? $pk_cols[0] : null;

	return array(
		'pk_cols'       => $pk_cols,
		'single_int_pk' => $single_int_pk,
		'blob_cols'     => $blob_cols,
	);
}

/**
 * Formatiert einen Datenbankwert sicher für INSERT-Statements inkl. remove_placeholder_escape().
 */
function owpd_backup_format_sql_value( $val, $is_blob = false ) {
	global $wpdb;

	if ( $val === null ) {
		return 'NULL';
	}

	if ( $is_blob ) {
		if ( $val === '' ) {
			return "''";
		}
		return '0x' . bin2hex( (string) $val );
	}

	if ( is_numeric( $val ) && ! preg_match( '/^0\d+/', (string) $val ) && ! is_string( $val ) ) {
		return (string) $val;
	}

	$escaped = $wpdb->remove_placeholder_escape( esc_sql( (string) $val ) );
	return "'" . $escaped . "'";
}

/**
 * 1) Datenbank-Dump als .sql.gz erstellen (konsistenter Snapshot & 1-MB-INSERT-Chunking)
 */
function owpd_rest_backup_db( WP_REST_Request $request ) {
	global $wpdb;
	owpd_backup_register_fatal_guard();

	if ( ! function_exists( 'gzopen' ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'PHP zlib/gzopen extension is not available on this server.',
		), 500 );
	}

	@set_time_limit( 300 );

	$dir      = owpd_backup_get_dir( true );
	$slug     = owpd_backup_site_slug();
	$token    = wp_generate_password( 12, false, false );
	$filename = sprintf( 'owpd-db-%s-%s-%s.sql.gz', $slug, gmdate( 'Y-m-d_H-i-s' ), $token );
	$filepath = $dir . '/' . $filename;

	$gz = @gzopen( $filepath, 'wb6' );
	if ( ! $gz ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Could not create backup file in ' . $dir,
		), 500 );
	}

	// Konsistenten InnoDB-Snapshot starten (kein Lock für Leser/Schreiber)
	$in_transaction = false;
	$wpdb->suppress_errors( true );
	$wpdb->query( 'SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ' );
	if ( $wpdb->query( 'START TRANSACTION WITH CONSISTENT SNAPSHOT' ) !== false ) {
		$in_transaction = true;
	}
	$wpdb->suppress_errors( false );

	$header  = "-- OWPD Database Backup\n";
	$header .= "-- Site: " . home_url() . "\n";
	$header .= "-- Generated: " . gmdate( 'c' ) . "\n\n";
	$header .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n";
	gzwrite( $gz, $header );

	$max_insert_bytes = 1024 * 1024; // Max. 1 MB pro INSERT-Statement (schützt vor max_allowed_packet)
	$tables           = $wpdb->get_col( 'SHOW TABLES' );

	foreach ( $tables as $table ) {
		$escaped_table = str_replace( '`', '``', $table );
		gzwrite( $gz, "DROP TABLE IF EXISTS `{$escaped_table}`;\n" );

		$create_row = $wpdb->get_row( "SHOW CREATE TABLE `{$escaped_table}`", ARRAY_N );
		if ( $create_row && isset( $create_row[1] ) ) {
			gzwrite( $gz, $create_row[1] . ";\n\n" );
		}

		$meta      = owpd_backup_inspect_table( $escaped_table );
		$int_pk    = $meta['single_int_pk'];
		$blob_cols = $meta['blob_cols'];
		$order_by  = '';

		if ( ! empty( $meta['pk_cols'] ) ) {
			$pk_escaped = array_map( function ( $c ) {
				return '`' . str_replace( '`', '``', $c ) . '`';
			}, $meta['pk_cols'] );
			$order_by   = ' ORDER BY ' . implode( ', ', $pk_escaped ) . ' ASC';
		}

		$offset  = 0;
		$limit   = 500;
		$last_id = null;

		while ( true ) {
			if ( $int_pk !== null ) {
				$pk_ident = '`' . str_replace( '`', '``', $int_pk ) . '`';
				if ( $last_id === null ) {
					$query = $wpdb->prepare(
						"SELECT * FROM `{$escaped_table}` ORDER BY {$pk_ident} ASC LIMIT %d",
						$limit
					);
				} else {
					$query = $wpdb->prepare(
						"SELECT * FROM `{$escaped_table}` WHERE {$pk_ident} > %d ORDER BY {$pk_ident} ASC LIMIT %d",
						$last_id,
						$limit
					);
				}
			} else {
				$query = $wpdb->prepare(
					"SELECT * FROM `{$escaped_table}`{$order_by} LIMIT %d OFFSET %d",
					$limit,
					$offset
				);
			}

			$rows = $wpdb->get_results( $query, ARRAY_A );
			if ( empty( $rows ) ) {
				break;
			}

			$columns  = array_keys( $rows[0] );
			$col_list = '`' . implode( '`, `', array_map( function ( $c ) {
				return str_replace( '`', '``', $c );
			}, $columns ) ) . '`';

			$values_sql    = array();
			$current_bytes = 0;

			foreach ( $rows as $row ) {
				$vals = array();
				foreach ( $row as $col_name => $val ) {
					$vals[] = owpd_backup_format_sql_value( $val, isset( $blob_cols[ $col_name ] ) );
				}
				$row_sql        = '(' . implode( ', ', $vals ) . ')';
				$row_bytes      = strlen( $row_sql );

				if ( ! empty( $values_sql ) && ( $current_bytes + $row_bytes ) > $max_insert_bytes ) {
					gzwrite( $gz, "INSERT INTO `{$escaped_table}` ({$col_list}) VALUES\n" . implode( ",\n", $values_sql ) . ";\n" );
					$values_sql    = array();
					$current_bytes = 0;
				}

				$values_sql[]   = $row_sql;
				$current_bytes += $row_bytes + 2;
			}

			if ( ! empty( $values_sql ) ) {
				gzwrite( $gz, "INSERT INTO `{$escaped_table}` ({$col_list}) VALUES\n" . implode( ",\n", $values_sql ) . ";\n" );
			}

			if ( $int_pk !== null ) {
				$last_row = end( $rows );
				$last_id  = (int) $last_row[ $int_pk ];
			} else {
				$offset += $limit;
			}

			if ( count( $rows ) < $limit ) {
				break;
			}
		}

		gzwrite( $gz, "\n" );
	}

	if ( $in_transaction ) {
		$wpdb->suppress_errors( true );
		$wpdb->query( 'COMMIT' );
		$wpdb->suppress_errors( false );
	}

	gzwrite( $gz, "SET FOREIGN_KEY_CHECKS = 1;\n" );
	gzclose( $gz );

	if ( ! file_exists( $filepath ) || filesize( $filepath ) === 0 ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Generated database dump is empty.',
		), 500 );
	}

	return new WP_REST_Response( array(
		'ok'   => true,
		'file' => $filename,
		'size' => filesize( $filepath ),
	), 200 );
}

/**
 * 2) Files-Backup: Schnelle, speichersparende Dateilisten-Inventarisierung
 */
function owpd_rest_backup_files_init( WP_REST_Request $request ) {
	owpd_backup_register_fatal_guard();

	if ( ! class_exists( 'ZipArchive' ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'PHP ZipArchive extension is not available on this server.',
		), 500 );
	}

	@set_time_limit( 180 );

	$params         = $request->get_json_params();
	$exclude_config = is_array( $params ) && ! empty( $params['excludeConfig'] );

	$dir       = owpd_backup_get_dir( true );
	$slug      = owpd_backup_site_slug();
	$job_id    = wp_generate_password( 16, false, false );
	$token     = wp_generate_password( 10, false, false );
	$zip_name  = sprintf( 'owpd-files-%s-%s-%s.zip', $slug, gmdate( 'Y-m-d_H-i-s' ), $token );
	$zip_path  = $dir . '/' . $zip_name;
	$meta_path = $dir . '/owpd-job-' . $job_id . '.json';
	$list_path = $dir . '/owpd-job-' . $job_id . '.list';

	$list_fp = @fopen( $list_path, 'wb' );
	if ( ! $list_fp ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Could not write job manifest file.',
		), 500 );
	}

	$total      = 0;
	$abspath    = wp_normalize_path( ABSPATH );
	$wp_content = wp_normalize_path( WP_CONTENT_DIR );

	if ( ! $exclude_config ) {
		if ( is_file( $abspath . 'wp-config.php' ) && is_readable( $abspath . 'wp-config.php' ) ) {
			fwrite( $list_fp, "wp-config.php\t" . $abspath . "wp-config.php\n" );
			$total++;
		} else {
			$parent_cfg = dirname( rtrim( $abspath, '/' ) ) . '/wp-config.php';
			if ( is_file( $parent_cfg ) && is_readable( $parent_cfg ) ) {
				fwrite( $list_fp, "wp-config.php\t" . $parent_cfg . "\n" );
				$total++;
			}
		}
	}

	$excluded_dir_names = array(
		'owpd-backups',
		'cache',
		'litespeed',
		'w3tc-config',
		'updraft',
		'ai1wm-backups',
		'backups-dup-lite',
		'backups-dup-pro',
		'node_modules',
		'.git',
	);

	if ( is_dir( $wp_content ) ) {
		try {
			$dir_iter = new RecursiveDirectoryIterator(
				$wp_content,
				FilesystemIterator::SKIP_DOTS | FilesystemIterator::CURRENT_AS_FILEINFO
			);

			$filter_iter = new RecursiveCallbackFilterIterator(
				$dir_iter,
				function ( $current ) use ( $excluded_dir_names ) {
					if ( $current->isLink() ) {
						return false;
					}
					if ( $current->isDir() ) {
						return ! in_array( $current->getFilename(), $excluded_dir_names, true );
					}
					return true;
				}
			);

			$iterator = new RecursiveIteratorIterator(
				$filter_iter,
				RecursiveIteratorIterator::LEAVES_ONLY,
				RecursiveIteratorIterator::CATCH_GET_CHILD
			);

			$prefix_len = strlen( rtrim( $wp_content, '/' ) ) + 1;

			foreach ( $iterator as $file_info ) {
				if ( ! $file_info->isFile() || ! $file_info->isReadable() ) {
					continue;
				}

				$full_path = wp_normalize_path( $file_info->getPathname() );
				$rel_path  = 'wp-content/' . substr( $full_path, $prefix_len );

				fwrite( $list_fp, $rel_path . "\t" . $full_path . "\n" );
				$total++;
			}
		} catch ( Throwable $e ) {
			fclose( $list_fp );
			@unlink( $list_path );
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'Directory scan error: ' . $e->getMessage(),
			), 500 );
		}
	}

	fclose( $list_fp );

	$job_meta = array(
		'zipName'   => $zip_name,
		'zipPath'   => $zip_path,
		'listPath'  => $list_path,
		'total'     => $total,
		'processed' => 0,
	);

	file_put_contents( $meta_path, wp_json_encode( $job_meta ) );

	return new WP_REST_Response( array(
		'ok'    => true,
		'jobId' => $job_id,
		'total' => $total,
	), 200 );
}

/**
 * 3) Files-Backup: Speicherschonendes Chunked-Zipping (max. 250 Dateien / 25 MB / 3.5s pro Request)
 */
function owpd_rest_backup_files_step( WP_REST_Request $request ) {
	owpd_backup_register_fatal_guard();

	try {
		$params = $request->get_json_params();
		if ( ! is_array( $params ) ) {
			$raw_body = $request->get_body();
			$params   = json_decode( (string) $raw_body, true );
		}
		$job_id = isset( $params['jobId'] ) ? preg_replace( '/[^a-zA-Z0-9]/', '', (string) $params['jobId'] ) : '';

		if ( empty( $job_id ) ) {
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'Missing jobId in step request.',
			), 400 );
		}

		$dir       = owpd_backup_get_dir( false );
		$meta_path = $dir . '/owpd-job-' . $job_id . '.json';

		if ( ! file_exists( $meta_path ) ) {
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'Backup job not found or expired.',
			), 404 );
		}

		@set_time_limit( 120 );

		$job = json_decode( (string) file_get_contents( $meta_path ), true );
		if ( ! is_array( $job ) || empty( $job['listPath'] ) || ! file_exists( $job['listPath'] ) ) {
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'Corrupted or missing backup file list.',
			), 500 );
		}

		$zip      = new ZipArchive();
		$flags    = ( (int) $job['processed'] === 0 ) ? ( ZipArchive::CREATE | ZipArchive::OVERWRITE ) : ZipArchive::CREATE;
		$open_res = $zip->open( $job['zipPath'], $flags );
		if ( $open_res !== true ) {
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'Unable to open ZIP archive (ZipArchive code ' . $open_res . ').',
			), 500 );
		}

		$no_compress_exts = array(
			'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif',
			'mp4', 'webm', 'mov', 'mp3', 'ogg', 'wav',
			'zip', 'gz', 'tar', '7z', 'rar', 'pdf', 'woff', 'woff2',
		);

		$start_time  = microtime( true );
		$time_budget = 3.5;
		$max_batch   = 250;
		$max_bytes   = 25 * 1024 * 1024;
		$count_batch = 0;
		$bytes_batch = 0;

		$total     = (int) $job['total'];
		$processed = (int) $job['processed'];

		$file_obj = new SplFileObject( $job['listPath'], 'rb' );
		if ( $processed > 0 ) {
			$file_obj->seek( $processed );
		}

		while ( $processed < $total && ! $file_obj->eof() ) {
			$line = rtrim( (string) $file_obj->current(), "\r\n" );
			$file_obj->next();

			if ( $line !== '' && strpos( $line, "\t" ) !== false ) {
				list( $rel, $abs ) = explode( "\t", $line, 2 );
				if ( is_file( $abs ) && is_readable( $abs ) ) {
					$fsize = (int) @filesize( $abs );
					if ( $zip->addFile( $abs, $rel ) ) {
						$bytes_batch += $fsize;
						$ext = strtolower( pathinfo( $rel, PATHINFO_EXTENSION ) );
						if ( in_array( $ext, $no_compress_exts, true ) && method_exists( $zip, 'setCompressionName' ) ) {
							$zip->setCompressionName( $rel, ZipArchive::CM_STORE );
						}
					}
				}
			}

			$processed++;
			$count_batch++;

			if (
				$count_batch >= $max_batch ||
				$bytes_batch >= $max_bytes ||
				( microtime( true ) - $start_time ) >= $time_budget
			) {
				break;
			}
		}

		$file_obj = null;

		if ( ! $zip->close() ) {
			return new WP_REST_Response( array(
				'ok'      => false,
				'message' => 'ZipArchive::close() failed while writing chunk.',
			), 500 );
		}

		$done = ( $processed >= $total );
		if ( $done ) {
			@unlink( $meta_path );
			@unlink( $job['listPath'] );
			$final_size = file_exists( $job['zipPath'] ) ? filesize( $job['zipPath'] ) : 0;

			return new WP_REST_Response( array(
				'ok'        => true,
				'done'      => true,
				'processed' => $processed,
				'total'     => $total,
				'file'      => $job['zipName'],
				'size'      => $final_size,
			), 200 );
		}

		$job['processed'] = $processed;
		file_put_contents( $meta_path, wp_json_encode( $job ) );

		return new WP_REST_Response( array(
			'ok'        => true,
			'done'      => false,
			'processed' => $processed,
			'total'     => $total,
		), 200 );

	} catch ( Throwable $e ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Backup step exception: ' . $e->getMessage() . ' (' . basename( $e->getFile() ) . ':' . $e->getLine() . ')',
		), 500 );
	}
}

/**
 * 4) Sicheres Streaming des Backup-Archivs (inkl. HTTP Range Support ohne vorzeitiges Auto-Delete,
 * damit Chunk-Retries zuverlässig funktionieren; Löschung erfolgt über /backup/cleanup oder GC)
 */
function owpd_rest_backup_download( WP_REST_Request $request ) {
	owpd_backup_register_fatal_guard();

	$raw_file = (string) $request->get_param( 'file' );
	$filename = basename( $raw_file );

	if ( ! preg_match( '/^owpd-(db|files)-[a-zA-Z0-9_.-]+\.(sql\.gz|zip)$/', $filename ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Invalid backup filename.',
		), 400 );
	}

	$dir      = owpd_backup_get_dir( false );
	$filepath = $dir . '/' . $filename;

	if ( ! file_exists( $filepath ) || ! is_readable( $filepath ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Backup file not found on server.',
		), 404 );
	}

	$filesize = (int) filesize( $filepath );
	$mime     = ( substr( $filename, -4 ) === '.zip' ) ? 'application/zip' : 'application/gzip';

	@set_time_limit( 300 );

	while ( ob_get_level() > 0 ) {
		@ob_end_clean();
	}

	header_remove( 'Access-Control-Allow-Origin' );
	$origin = get_http_origin();
	if ( $origin ) {
		header( 'Access-Control-Allow-Origin: ' . $origin );
		header( 'Access-Control-Allow-Credentials: true' );
	} else {
		header( 'Access-Control-Allow-Origin: *' );
	}
	header( 'Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, X-OWPD-File-Size' );
	header( 'Accept-Ranges: bytes' );
	header( 'Content-Type: ' . $mime );
	header( 'Content-Disposition: attachment; filename="' . $filename . '"' );
	header( 'X-OWPD-File-Size: ' . $filesize );
	header( 'Cache-Control: no-store, no-cache, must-revalidate, max-age=0' );
	header( 'Pragma: no-cache' );

	$start      = 0;
	$end        = $filesize - 1;
	$is_partial = false;

	$range_header = $request->get_header( 'range' );
	if ( empty( $range_header ) && ! empty( $_SERVER['HTTP_RANGE'] ) ) {
		$range_header = sanitize_text_field( wp_unslash( $_SERVER['HTTP_RANGE'] ) );
	}

	if ( ! empty( $range_header ) && preg_match( '/bytes=(\d*)-(\d*)/i', $range_header, $matches ) ) {
		$range_start = ( $matches[1] !== '' ) ? (int) $matches[1] : 0;
		$range_end   = ( $matches[2] !== '' ) ? (int) $matches[2] : ( $filesize - 1 );

		if ( $range_start > $range_end || $range_start >= $filesize ) {
			status_header( 416 );
			header( 'Content-Range: bytes */' . $filesize );
			exit;
		}

		$start      = $range_start;
		$end        = min( $range_end, $filesize - 1 );
		$is_partial = true;
	}

	$length = ( $end - $start ) + 1;

	if ( $is_partial ) {
		status_header( 206 );
		header( sprintf( 'Content-Range: bytes %d-%d/%d', $start, $end, $filesize ) );
	} else {
		status_header( 200 );
	}

	header( 'Content-Length: ' . $length );

	$fp = fopen( $filepath, 'rb' );
	if ( $fp ) {
		if ( $start > 0 ) {
			fseek( $fp, $start );
		}

		$remaining = $length;
		while ( $remaining > 0 && ! feof( $fp ) ) {
			$read_len = min( 524288, $remaining ); // 512 KB Chunks
			$buffer   = fread( $fp, $read_len );
			if ( $buffer === false ) {
				break;
			}
			echo $buffer;
			flush();
			$remaining -= strlen( $buffer );
		}
		fclose( $fp );
	}

	exit;
}

/**
 * 5) Explizites Cleanup nach erfolgreichem oder abgebrochenem Client-Download
 */
function owpd_rest_backup_cleanup( WP_REST_Request $request ) {
	$params = $request->get_json_params();
	if ( ! is_array( $params ) ) {
		$params = json_decode( (string) $request->get_body(), true );
	}

	$raw_file = isset( $params['file'] ) ? (string) $params['file'] : '';
	$filename = basename( $raw_file );

	if ( ! preg_match( '/^owpd-(db|files)-[a-zA-Z0-9_.-]+\.(sql\.gz|zip)$/', $filename ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'message' => 'Invalid backup filename.',
		), 400 );
	}

	$dir      = owpd_backup_get_dir( false );
	$filepath = $dir . '/' . $filename;

	if ( file_exists( $filepath ) ) {
		@unlink( $filepath );
	}

	return new WP_REST_Response( array(
		'ok' => true,
	), 200 );
}

```


---
## File: `companion-plugin/includes/filemanager.php`
```php
<?php
/**
 * OWPD Companion Module: File Manager & Code Editor with Auto-Rollback
  * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

if ( ! defined( 'OWPD_ROLLBACK_STATE_FILE' ) ) {
	define( 'OWPD_ROLLBACK_STATE_FILE', WP_CONTENT_DIR . '/.owpd-rollback.json' );
}

/**
 * Prüft, ob der File Manager durch WordPress-Konstanten deaktiviert ist.
 */
function owpd_fm_is_disabled_by_config() {
	if ( defined( 'OWPD_DISABLE_FILE_MANAGER' ) && OWPD_DISABLE_FILE_MANAGER ) {
		return 'File Manager is disabled via OWPD_DISABLE_FILE_MANAGER.';
	}
	if ( defined( 'DISALLOW_FILE_MODS' ) && DISALLOW_FILE_MODS ) {
		return 'File editing is disabled because DISALLOW_FILE_MODS is active.';
	}
	if ( defined( 'DISALLOW_FILE_EDIT' ) && DISALLOW_FILE_EDIT ) {
		return 'File editing is disabled because DISALLOW_FILE_EDIT is active.';
	}
	return false;
}

/**
 * Liefert das geschützte Verzeichnis für File-Manager-Backups (wp-content/uploads/owpd-backups/)
 * und bereinigt veraltete Editor-Backups (> 24 Stunden).
 */
function owpd_fm_get_protected_backup_dir( $run_gc = false ) {
	if ( function_exists( 'owpd_backup_get_dir' ) ) {
		$dir = owpd_backup_get_dir( false );
	} else {
		$uploads = wp_upload_dir();
		$dir     = trailingslashit( $uploads['basedir'] ) . 'owpd-backups';
		if ( ! file_exists( $dir ) ) {
			wp_mkdir_p( $dir );
		}
		$htaccess = $dir . '/.htaccess';
		$rules    = "<IfModule mod_authz_core.c>\n\tRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n\tOrder deny,allow\n\tDeny from all\n</IfModule>\n";
		if ( ! file_exists( $htaccess ) ) {
			@file_put_contents( $htaccess, $rules );
		}
		$index = $dir . '/index.php';
		if ( ! file_exists( $index ) ) {
			@file_put_contents( $index, "<?php // Silence is golden.\n" );
		}
	}

	if ( $run_gc ) {
		$cutoff = time() - DAY_IN_SECONDS;
		foreach ( glob( $dir . '/owpd-fm-bak-*' ) ?: array() as $old_bak ) {
			if ( is_file( $old_bak ) && @filemtime( $old_bak ) < $cutoff ) {
				@unlink( $old_bak );
			}
		}
	}

	return $dir;
}

/**
 * Erzeugt den Dateipfad für die geschützte Sicherungskopie einer Datei.
 */
function owpd_fm_get_backup_filepath( $real_file ) {
	$dir  = owpd_fm_get_protected_backup_dir( false );
	$hash = hash( 'sha256', wp_normalize_path( (string) $real_file ) );
	return $dir . '/owpd-fm-bak-' . $hash . '.bak';
}

/**
 * 1. Früher Shutdown-Handler für automatisches PHP-Rollback bei Fatal Errors
 */
function owpd_fm_register_shutdown_rollback() {
	register_shutdown_function( function () {
		if ( ! file_exists( OWPD_ROLLBACK_STATE_FILE ) ) {
			return;
		}

		$error       = error_get_last();
		$fatal_types = [ E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR ];
		$is_fatal    = is_array( $error ) && in_array( $error['type'], $fatal_types, true );

		$raw   = @file_get_contents( OWPD_ROLLBACK_STATE_FILE );
		$state = $raw ? json_decode( $raw, true ) : null;
		if ( ! is_array( $state ) || empty( $state['target'] ) || empty( $state['backup'] ) ) {
			@unlink( OWPD_ROLLBACK_STATE_FILE );
			return;
		}

		if ( ! $is_fatal ) {
			if ( empty( $GLOBALS['owpd_fm_just_wrote'] ) ) {
				@unlink( OWPD_ROLLBACK_STATE_FILE );
			}
			return;
		}

		if ( time() - (int) ( $state['timestamp'] ?? 0 ) <= 120 && file_exists( $state['backup'] ) ) {
			@copy( $state['backup'], $state['target'] );
			@unlink( $state['backup'] );
		}
		@unlink( OWPD_ROLLBACK_STATE_FILE );
	} );
}
owpd_fm_register_shutdown_rollback();

/**
 * 2. REST-Routen registrieren
 */
add_action( 'rest_api_init', function () {
	$namespace = 'owpd/v1';

	register_rest_route( $namespace, '/files/list', [
		'methods'             => 'GET',
		'callback'            => 'owpd_fm_rest_list',
		'permission_callback' => 'owpd_fm_permission_check',
	] );

	register_rest_route( $namespace, '/files/read', [
		'methods'             => 'GET',
		'callback'            => 'owpd_fm_rest_read',
		'permission_callback' => 'owpd_fm_permission_check',
	] );

	register_rest_route( $namespace, '/files/write', [
		'methods'             => 'POST',
		'callback'            => 'owpd_fm_rest_write',
		'permission_callback' => 'owpd_fm_permission_check',
	] );

	register_rest_route( $namespace, '/files/rollback', [
		'methods'             => 'POST',
		'callback'            => 'owpd_fm_rest_rollback',
		'permission_callback' => 'owpd_fm_permission_check',
	] );

	register_rest_route( $namespace, '/files/health', [
		'methods'             => 'GET',
		'callback'            => 'owpd_fm_rest_health',
		'permission_callback' => 'owpd_fm_permission_check',
	] );
} );

/**
 * Auth- & Security-Prüfung: Erst Auth/Capabilities prüfen, danach DISALLOW_*-Konstanten
 */
function owpd_fm_permission_check( WP_REST_Request $request ) {
	if ( function_exists( 'owpd_check_super_admin_permission' ) ) {
		$auth_result = owpd_check_super_admin_permission( $request );
	} elseif ( function_exists( 'owpd_check_admin_permission' ) ) {
		$auth_result = owpd_check_admin_permission( $request, true );
	} elseif ( is_multisite() && ! is_super_admin() ) {
		$auth_result = new WP_Error( 'owpd_forbidden', 'Super Admin privileges required.', [ 'status' => 403 ] );
	} elseif ( current_user_can( 'manage_options' ) ) {
		$auth_result = true;
	} else {
		$auth_result = new WP_Error( 'owpd_forbidden', 'Unauthorized access.', [ 'status' => 403 ] );
	}

	if ( is_wp_error( $auth_result ) || $auth_result !== true ) {
		return $auth_result;
	}

	$disabled_reason = owpd_fm_is_disabled_by_config();
	if ( $disabled_reason !== false ) {
		return new WP_Error( 'owpd_file_edit_disabled', $disabled_reason, [ 'status' => 403 ] );
	}

	return true;
}

/**
 * Normalisiert Dateisystempfade plattformübergreifend (Windows + Linux/macOS)
 */
function owpd_fm_normalize_path( $path ) {
	$real = realpath( $path );
	$norm = str_replace( '\\', '/', $real !== false ? $real : (string) $path );
	return rtrim( $norm, '/' );
}

/**
 * Prüft case-insensitiv auf Windows und case-sensitiv auf Unix, ob $path in $base liegt
 */
function owpd_fm_is_subpath( $path, $base ) {
	$path_norm = owpd_fm_normalize_path( $path );
	$base_norm = owpd_fm_normalize_path( $base );
	if ( $path_norm === '' || $base_norm === '' ) {
		return false;
	}

	if ( PHP_OS_FAMILY === 'Windows' ) {
		return strcasecmp( $path_norm, $base_norm ) === 0
			|| stripos( $path_norm, $base_norm . '/' ) === 0;
	}

	return $path_norm === $base_norm
		|| strpos( $path_norm, $base_norm . '/' ) === 0;
}

/**
 * Pfad sicher innerhalb von ABSPATH auflösen (Anti-Directory-Traversal)
 */
function owpd_fm_resolve_safe_path( $relative_path ) {
	$root = realpath( ABSPATH );
	if ( ! $root ) {
		return new WP_Error( 'owpd_root_error', 'ABSPATH could not be resolved.', [ 'status' => 500 ] );
	}

	$clean     = ltrim( str_replace( [ '\\', "\0" ], [ '/', '' ], (string) $relative_path ), '/' );
	$candidate = $root . ( $clean !== '' ? '/' . $clean : '' );
	$real      = realpath( $candidate );

	if ( ! $real ) {
		return new WP_Error( 'owpd_not_found', 'Path does not exist.', [ 'status' => 404 ] );
	}

	if ( ! owpd_fm_is_subpath( $real, $root ) ) {
		return new WP_Error( 'owpd_traversal', 'Path outside WordPress root is forbidden.', [ 'status' => 403 ] );
	}

	return $real;
}

/**
 * Prüft zuverlässig, ob eine Datei als kritische Systemdatei eingestuft wird
 */
function owpd_fm_is_critical_path( $real_path, $rel_hint = '' ) {
	$base           = basename( (string) $real_path );
	$critical_names = [ 'wp-config.php', '.htaccess', 'owpd-companion.php', 'filemanager.php', 'auth.php', 'backup.php', 'login.php' ];
	if ( in_array( $base, $critical_names, true ) ) {
		return true;
	}

	if ( defined( 'WP_CONTENT_DIR' ) && owpd_fm_is_subpath( $real_path, WP_CONTENT_DIR ) ) {
		return false;
	}

	$rel_clean = ltrim( str_replace( '\\', '/', (string) $rel_hint ), '/' );
	if ( $rel_clean !== '' && strpos( $rel_clean, '..' ) === false ) {
		if ( strpos( $rel_clean, 'wp-content/' ) === 0 ) {
			return false;
		}
	}

	return true;
}

/**
 * GET /wp-json/owpd/v1/files/health
 */
function owpd_fm_rest_health() {
	if ( file_exists( OWPD_ROLLBACK_STATE_FILE ) ) {
		@unlink( OWPD_ROLLBACK_STATE_FILE );
	}

	return rest_ensure_response( [
		'ok'   => true,
		'time' => time(),
	] );
}

/**
 * GET /wp-json/owpd/v1/files/list?path=wp-content
 */
function owpd_fm_rest_list( WP_REST_Request $request ) {
	$rel_path = $request->get_param( 'path' ) ?? 'wp-content';
	$real_dir = owpd_fm_resolve_safe_path( $rel_path );
	if ( is_wp_error( $real_dir ) ) {
		return $real_dir;
	}

	if ( ! is_dir( $real_dir ) ) {
		return new WP_Error( 'owpd_not_dir', 'Target is not a directory.', [ 'status' => 400 ] );
	}

	$current_rel = trim( str_replace( '\\', '/', (string) $rel_path ), '/' );

	$entries = @scandir( $real_dir );
	if ( $entries === false ) {
		return new WP_Error( 'owpd_read_dir_failed', 'Could not read directory.', [ 'status' => 500 ] );
	}

	$dirs          = [];
	$files         = [];
	$editable_exts = [ 'php', 'js', 'css', 'scss', 'json', 'html', 'htm', 'txt', 'md', 'xml', 'svg', 'yml', 'yaml', 'ini', 'log', 'htaccess' ];
	$allow_crit    = defined( 'OWPD_ALLOW_CRITICAL_FILE_WRITE' ) && OWPD_ALLOW_CRITICAL_FILE_WRITE;

	foreach ( $entries as $entry ) {
		if ( $entry === '.' || $entry === '..' ) {
			continue;
		}
		if ( substr( $entry, -9 ) === '.owpd-bak' || $entry === '.owpd-rollback.json' ) {
			continue;
		}

		$full        = $real_dir . DIRECTORY_SEPARATOR . $entry;
		$item_rel    = ( $current_rel !== '' ? $current_rel . '/' : '' ) . $entry;
		$is_dir      = is_dir( $full );
		$is_critical = ! $is_dir && owpd_fm_is_critical_path( $full, $item_rel );
		$ext         = $is_dir ? '' : strtolower( pathinfo( $entry, PATHINFO_EXTENSION ) );
		if ( ! $is_dir && $entry === '.htaccess' ) {
			$ext = 'htaccess';
		}

		$record = [
			'name'     => $entry,
			'path'     => $item_rel,
			'type'     => $is_dir ? 'dir' : 'file',
			'size'     => $is_dir ? 0 : (int) @filesize( $full ),
			'mtime'    => (int) @filemtime( $full ),
			'writable' => is_writable( $full ) && ( ! $is_critical || $allow_crit ),
			'critical' => $is_critical,
			'editable' => ! $is_dir && in_array( $ext, $editable_exts, true ),
			'ext'      => $ext,
		];

		if ( $is_dir ) {
			$dirs[] = $record;
		} else {
			$files[] = $record;
		}
	}

	usort( $dirs, fn( $a, $b ) => strcasecmp( $a['name'], $b['name'] ) );
	usort( $files, fn( $a, $b ) => strcasecmp( $a['name'], $b['name'] ) );

	return rest_ensure_response( [
		'ok'    => true,
		'path'  => $current_rel,
		'items' => array_merge( $dirs, $files ),
	] );
}

/**
 * GET /wp-json/owpd/v1/files/read?path=wp-content/themes/...
 */
function owpd_fm_rest_read( WP_REST_Request $request ) {
	$rel_path = $request->get_param( 'path' );
	if ( ! $rel_path ) {
		return new WP_Error( 'owpd_missing_path', 'Parameter path is required.', [ 'status' => 400 ] );
	}

	$real_file = owpd_fm_resolve_safe_path( $rel_path );
	if ( is_wp_error( $real_file ) ) {
		return $real_file;
	}

	if ( ! is_file( $real_file ) ) {
		return new WP_Error( 'owpd_not_file', 'Target is not a file.', [ 'status' => 400 ] );
	}

	$size = (int) @filesize( $real_file );
	if ( $size > 2 * 1024 * 1024 ) {
		return new WP_Error( 'owpd_too_large', 'File exceeds 2 MB editor limit.', [ 'status' => 413 ] );
	}

	$content = @file_get_contents( $real_file );
	if ( $content === false ) {
		return new WP_Error( 'owpd_read_failed', 'Could not read file.', [ 'status' => 500 ] );
	}

	if ( strpos( $content, "\0" ) !== false ) {
		return new WP_Error( 'owpd_binary_file', 'Binary files cannot be opened in the code editor.', [ 'status' => 415 ] );
	}

	$clean_rel   = trim( str_replace( '\\', '/', (string) $rel_path ), '/' );
	$is_critical = owpd_fm_is_critical_path( $real_file, $clean_rel );
	$allow_crit  = defined( 'OWPD_ALLOW_CRITICAL_FILE_WRITE' ) && OWPD_ALLOW_CRITICAL_FILE_WRITE;

	return rest_ensure_response( [
		'ok'       => true,
		'path'     => $clean_rel,
		'name'     => basename( $real_file ),
		'size'     => $size,
		'mtime'    => (int) @filemtime( $real_file ),
		'writable' => is_writable( $real_file ) && ( ! $is_critical || $allow_crit ),
		'critical' => $is_critical,
		'content'  => $content,
	] );
}

/**
 * PHP-Linting über CLI, sofern auf dem Server verfügbar
 */
function owpd_fm_lint_php_code( $code ) {
	if ( ! function_exists( 'exec' ) ) {
		return [ 'checked' => false, 'valid' => true ];
	}

	$disabled = array_map( 'trim', explode( ',', (string) ini_get( 'disable_functions' ) ) );
	if ( in_array( 'exec', $disabled, true ) ) {
		return [ 'checked' => false, 'valid' => true ];
	}

	$tmp = wp_tempnam( 'owpd-lint' );
	if ( ! $tmp ) {
		return [ 'checked' => false, 'valid' => true ];
	}

	file_put_contents( $tmp, $code );
	$output    = [];
	$exit_code = 0;
	@exec( 'php -l ' . escapeshellarg( $tmp ) . ' 2>&1', $output, $exit_code );
	@unlink( $tmp );

	if ( $exit_code !== 0 ) {
		$msg = trim( implode( "\n", $output ) );
		$msg = str_replace( $tmp, 'edited-file.php', $msg );
		return [
			'checked' => true,
			'valid'   => false,
			'error'   => $msg ?: 'PHP syntax error detected.',
		];
	}

	return [ 'checked' => true, 'valid' => true ];
}

/**
 * POST /wp-json/owpd/v1/files/write
 */
function owpd_fm_rest_write( WP_REST_Request $request ) {
	$params           = $request->get_json_params();
	$rel_path         = $params['path'] ?? '';
	$content          = $params['content'] ?? null;
	$confirm_critical = ! empty( $params['confirmCritical'] );

	if ( $rel_path === '' || ! is_string( $content ) ) {
		return new WP_Error( 'owpd_invalid_payload', 'path and content are required.', [ 'status' => 400 ] );
	}

	$real_file = owpd_fm_resolve_safe_path( $rel_path );
	if ( is_wp_error( $real_file ) ) {
		return $real_file;
	}

	if ( ! is_file( $real_file ) || ! is_writable( $real_file ) ) {
		return new WP_Error( 'owpd_not_writable', 'File is not writable on server.', [ 'status' => 403 ] );
	}

	$clean_rel   = trim( str_replace( '\\', '/', (string) $rel_path ), '/' );
	$is_critical = owpd_fm_is_critical_path( $real_file, $clean_rel );

	if ( $is_critical ) {
		$allow_crit = defined( 'OWPD_ALLOW_CRITICAL_FILE_WRITE' ) && OWPD_ALLOW_CRITICAL_FILE_WRITE;
		if ( ! $allow_crit ) {
			return new WP_Error(
				'owpd_critical_write_forbidden',
				'Writing to critical system files (wp-config.php, Core, OWPD) is blocked server-side.',
				[ 'status' => 403 ]
			);
		}
		if ( ! $confirm_critical ) {
			return new WP_Error(
				'owpd_critical_confirmation_required',
				'Explicit confirmation is required to edit critical system files.',
				[ 'status' => 428 ]
			);
		}
	}

	$ext          = strtolower( pathinfo( $real_file, PATHINFO_EXTENSION ) );
	$lint_checked = false;

	// 1. Pre-Flight PHP-Syntaxprüfung
	if ( $ext === 'php' ) {
		$lint         = owpd_fm_lint_php_code( $content );
		$lint_checked = $lint['checked'];
		if ( ! $lint['valid'] ) {
			return new WP_Error( 'owpd_php_syntax_error', $lint['error'], [ 'status' => 422 ] );
		}
	}

	// 2. Geschützte Backup-Kopie im gesicherten owpd-backups-Verzeichnis anlegen + GC
	owpd_fm_get_protected_backup_dir( true );
	$backup_file = owpd_fm_get_backup_filepath( $real_file );
	if ( ! @copy( $real_file, $backup_file ) ) {
		return new WP_Error( 'owpd_backup_failed', 'Could not create safety backup before writing.', [ 'status' => 500 ] );
	}

	// 3. Rollback-Marker schreiben (wird beim nächsten fehlerfreien Request automatisch gelöscht)
	if ( $ext === 'php' ) {
		$GLOBALS['owpd_fm_just_wrote'] = true;
		@file_put_contents(
			OWPD_ROLLBACK_STATE_FILE,
			wp_json_encode( [
				'target'    => $real_file,
				'backup'    => $backup_file,
				'rel_path'  => $clean_rel,
				'timestamp' => time(),
			] )
		);
	}

	// 4. Datei schreiben
	$written = @file_put_contents( $real_file, $content );
	if ( $written === false ) {
		@copy( $backup_file, $real_file );
		@unlink( $backup_file );
		@unlink( OWPD_ROLLBACK_STATE_FILE );
		return new WP_Error( 'owpd_write_failed', 'Writing file failed; original restored.', [ 'status' => 500 ] );
	}

	if ( function_exists( 'opcache_invalidate' ) ) {
		@opcache_invalidate( $real_file, true );
	}

	return rest_ensure_response( [
		'ok'          => true,
		'path'        => $clean_rel,
		'size'        => (int) @filesize( $real_file ),
		'mtime'       => (int) @filemtime( $real_file ),
		'lintChecked' => $lint_checked,
		'hasBackup'   => file_exists( $backup_file ),
	] );
}

/**
 * POST /wp-json/owpd/v1/files/rollback
 */
function owpd_fm_rest_rollback( WP_REST_Request $request ) {
	$params   = $request->get_json_params();
	$rel_path = $params['path'] ?? '';

	if ( $rel_path === '' ) {
		return new WP_Error( 'owpd_missing_path', 'Parameter path is required.', [ 'status' => 400 ] );
	}

	$real_file = owpd_fm_resolve_safe_path( $rel_path );
	if ( is_wp_error( $real_file ) ) {
		return $real_file;
	}

	$backup_file = owpd_fm_get_backup_filepath( $real_file );
	// Fallback für ältere .owpd-bak-Dateien im Zielverzeichnis
	$legacy_backup = $real_file . '.owpd-bak';
	if ( ! file_exists( $backup_file ) && file_exists( $legacy_backup ) ) {
		$backup_file = $legacy_backup;
	}

	if ( ! file_exists( $backup_file ) ) {
		return new WP_Error( 'owpd_no_backup', 'No rollback backup available for this file.', [ 'status' => 404 ] );
	}

	if ( ! @copy( $backup_file, $real_file ) ) {
		return new WP_Error( 'owpd_rollback_failed', 'Could not restore backup file.', [ 'status' => 500 ] );
	}

	@unlink( $backup_file );
	if ( file_exists( $legacy_backup ) ) {
		@unlink( $legacy_backup );
	}
	if ( file_exists( OWPD_ROLLBACK_STATE_FILE ) ) {
		@unlink( OWPD_ROLLBACK_STATE_FILE );
	}

	if ( function_exists( 'opcache_invalidate' ) ) {
		@opcache_invalidate( $real_file, true );
	}

	$restored_content = @file_get_contents( $real_file );
	$clean_rel        = trim( str_replace( '\\', '/', (string) $rel_path ), '/' );

	return rest_ensure_response( [
		'ok'      => true,
		'path'    => $clean_rel,
		'content' => $restored_content !== false ? $restored_content : '',
	] );
}

```


---
## File: `companion-plugin/includes/login.php`
```php
<?php
/**
 * OWPD Companion - 1-Click Magic Login Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/login-token', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_create_login_token',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

/**
 * Erzeugt einen einmaligen, 30 Sekunden gültigen Auto-Login-Link.
 */
function owpd_rest_create_login_token() {
	$user_id = get_current_user_id();
	if ( ! $user_id ) {
		return new WP_Error( 'owpd_no_user', 'User not authenticated.', array( 'status' => 401 ) );
	}

	$ttl   = 30;
	$token = wp_generate_password( 48, false, false );
	set_transient( 'owpd_login_' . hash( 'sha256', $token ), $user_id, $ttl );

	$login_url = add_query_arg( array(
		'owpd_autologin' => $token,
	), admin_url() );

	return rest_ensure_response( array(
		'login_url'  => $login_url,
		'expires_in' => $ttl,
	) );
}

/**
 * Verarbeitet den Einmal-Login-Token atomar beim Aufruf von wp-admin.
 */
add_action( 'init', function () {
	if ( empty( $_GET['owpd_autologin'] ) ) {
		return;
	}

	global $wpdb;

	$token = sanitize_text_field( wp_unslash( $_GET['owpd_autologin'] ) );
	if ( strlen( $token ) !== 48 ) {
		wp_die( 'OWPD Login-Token ist ungültig.', 'OWPD Login', array( 'response' => 403 ) );
	}

	$token_hash = hash( 'sha256', $token );
	$key        = 'owpd_login_' . $token_hash;

	// Atomares Lock über Object-Cache (Redis/Memcached), falls aktiv
	if ( wp_using_ext_object_cache() ) {
		$lock_key = 'owpd_login_lock_' . $token_hash;
		if ( ! wp_cache_add( $lock_key, 1, 'owpd_login', 30 ) ) {
			wp_die( 'OWPD Login-Token wurde bereits verwendet.', 'OWPD Login', array( 'response' => 403 ) );
		}
	}

	$user_id = get_transient( $key );
	if ( ! $user_id ) {
		wp_die( 'OWPD Login-Token ist ungültig oder abgelaufen.', 'OWPD Login', array( 'response' => 403 ) );
	}

	// Atomares Konsumieren: Verhindert Race-Conditions bei parallelen Requests
	if ( ! wp_using_ext_object_cache() ) {
		$deleted = $wpdb->query(
			$wpdb->prepare(
				"DELETE FROM {$wpdb->options} WHERE option_name = %s",
				'_transient_' . $key
			)
		);
		delete_option( '_transient_timeout_' . $key );

		if ( (int) $deleted !== 1 ) {
			wp_die( 'OWPD Login-Token wurde bereits verwendet.', 'OWPD Login', array( 'response' => 403 ) );
		}
	} else {
		delete_transient( $key );
	}

	$user = get_user_by( 'id', (int) $user_id );
	if ( ! ( $user instanceof WP_User ) || ! user_can( $user, 'manage_options' ) ) {
		wp_die( 'OWPD Benutzerkonto ungültig.', 'OWPD Login', array( 'response' => 403 ) );
	}

	wp_clear_auth_cookie();
	wp_set_current_user( $user->ID );
	wp_set_auth_cookie( $user->ID, false );
	do_action( 'wp_login', $user->user_login, $user );

	wp_safe_redirect( admin_url() );
	exit;
}, 1 );

```


---
## File: `companion-plugin/includes/pairing.php`
```php
<?php
/**
 * OWPD Companion - 1-Click Pairing Code Generator
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'admin_menu', function () {
	add_options_page(
		'OWPD Companion',
		'OWPD Companion',
		'manage_options',
		'owpd-companion',
		'owpd_render_pairing_page'
	);
} );

// Direkter "Mit OWPD verbinden"-Link in der Plugin-Liste
add_filter( 'plugin_action_links_' . plugin_basename( OWPD_PLUGIN_DIR . 'owpd-companion.php' ), function ( $links ) {
	$url = admin_url( 'options-general.php?page=owpd-companion' );
	array_unshift(
		$links,
		'<a href="' . esc_url( $url ) . '"><strong>' . esc_html__( 'Mit OWPD verbinden', 'owpd-companion' ) . '</strong></a>'
	);
	return $links;
} );

function owpd_render_pairing_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}

	$pairing_code = '';
	$error_msg    = '';

	if ( isset( $_POST['owpd_generate_pairing'] ) && check_admin_referer( 'owpd_pairing_action', 'owpd_pairing_nonce' ) ) {
		if ( ! class_exists( 'WP_Application_Passwords' ) ) {
			$error_msg = __( 'Application Passwords werden von dieser WordPress-Installation nicht unterstützt (HTTPS erforderlich oder deaktiviert).', 'owpd-companion' );
		} else {
			$user = wp_get_current_user();
			$name = 'OWPD Extension (' . gmdate( 'Y-m-d H:i' ) . ')';

			$created = WP_Application_Passwords::create_new_application_password(
				$user->ID,
				array( 'name' => $name )
			);

			if ( is_wp_error( $created ) ) {
				$error_msg = $created->get_error_message();
			} else {
				$plain_password = $created[0];
				$payload        = array(
					'v'           => 1,
					'name'        => get_bloginfo( 'name' ) ?: parse_url( home_url(), PHP_URL_HOST ),
					'url'         => untrailingslashit( home_url() ),
					'username'    => $user->user_login,
					'appPassword' => $plain_password,
				);

				$pairing_code = 'OWPD1:' . base64_encode( wp_json_encode( $payload ) );
			}
		}
	}
	?>
	<div class="wrap" style="max-width: 680px;">
		<h1>OWPD Companion – 1-Click Pairing</h1>
		<p>Verbinde diese WordPress-Installation mit einem Klick in deiner OWPD Browser-Extension, ohne ein Application Password manuell anzulegen oder abzutippen.</p>

		<?php if ( $error_msg ) : ?>
			<div class="notice notice-error"><p><?php echo esc_html( $error_msg ); ?></p></div>
		<?php endif; ?>

		<?php if ( $pairing_code ) : ?>
			<div class="notice notice-success" style="padding: 12px 16px;">
				<p><strong>Pairing-Code wurde erstellt!</strong> Kopiere diesen Code und füge ihn in OWPD im Formular unter <em>„Quick-Pairing“</em> ein. (Der Code wird aus Sicherheitsgründen nur einmal angezeigt.)</p>
				<div style="display: flex; gap: 8px; margin-top: 8px;">
					<input
						type="text"
						id="owpd-pairing-code"
						class="large-text code"
						readonly
						value="<?php echo esc_attr( $pairing_code ); ?>"
						onclick="this.select();"
					/>
					<button
						type="button"
						class="button button-primary"
						onclick="navigator.clipboard.writeText(document.getElementById('owpd-pairing-code').value).then(() => { this.textContent = 'Kopiert ✓'; });"
					>
						Kopieren
					</button>
				</div>
			</div>
		<?php endif; ?>

		<form method="post" style="margin-top: 16px;">
			<?php wp_nonce_field( 'owpd_pairing_action', 'owpd_pairing_nonce' ); ?>
			<button type="submit" name="owpd_generate_pairing" class="button button-primary button-hero">
				Pairing-Code generieren
			</button>
		</form>
	</div>
	<?php
}

```


---
## File: `companion-plugin/includes/status.php`
```php
<?php
/**
 * OWPD Companion - System, Updates & Installed Components Status Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/status', array(
		'methods'             => 'GET',
		'callback'            => 'owpd_rest_get_status',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

// Status-Cache automatisch invalidieren, sobald Updates installiert oder Plugins/Themes geändert wurden
add_action( 'upgrader_process_complete', 'owpd_invalidate_status_cache' );
add_action( 'activated_plugin', 'owpd_invalidate_status_cache' );
add_action( 'deactivated_plugin', 'owpd_invalidate_status_cache' );
add_action( 'switch_theme', 'owpd_invalidate_status_cache' );

function owpd_invalidate_status_cache() {
	delete_transient( 'owpd_status_cache' );
}

/**
 * Extrahiert die beste verfügbare Icon-URL aus dem WordPress-Update-Objekt.
 */
function owpd_extract_update_icon_url( $update_obj ) {
	if ( ! is_object( $update_obj ) || empty( $update_obj->icons ) ) {
		return '';
	}

	$icons = is_array( $update_obj->icons )
		? $update_obj->icons
		: (array) $update_obj->icons;

	foreach ( array( 'svg', '2x', '1x', 'default' ) as $key ) {
		if ( ! empty( $icons[ $key ] ) && is_string( $icons[ $key ] ) ) {
			return esc_url_raw( $icons[ $key ] );
		}
	}

	return '';
}

/**
 * Liefert System- und Update-Status sowie alle installierten Plugins & Themes
 * für den WPVulnerability Security Audit und Remote Updates zurück.
 */
function owpd_rest_get_status( ?WP_REST_Request $request = null ) {
	$force_refresh = $request && '1' === (string) $request->get_param( 'force' );
	$cache_key     = 'owpd_status_cache';

	if ( ! $force_refresh ) {
		$cached = get_transient( $cache_key );
		if ( is_array( $cached ) ) {
			return rest_ensure_response( $cached );
		}
	}

	require_once ABSPATH . 'wp-admin/includes/update.php';
	require_once ABSPATH . 'wp-admin/includes/plugin.php';

	// Wenn ein Update-Transient nach einem Upgrade gelöscht wurde oder fehlt, frisch bei WP/Plugins/Themes prüfen
	$core_updates = get_site_transient( 'update_core' );
	if ( $force_refresh || ! is_object( $core_updates ) || empty( $core_updates->last_checked ) ) {
		wp_version_check( array(), true );
		$core_updates = get_site_transient( 'update_core' );
	}

	$core_update = false;
	$new_wp_ver  = '';

	if ( ! empty( $core_updates->updates ) ) {
		foreach ( $core_updates->updates as $upd ) {
			if ( isset( $upd->response ) && 'upgrade' === $upd->response ) {
				$core_update = true;
				$new_wp_ver  = $upd->current ?? '';
				break;
			}
		}
	}

	$plugin_update_trans = get_site_transient( 'update_plugins' );
	if ( $force_refresh || ! is_object( $plugin_update_trans ) || empty( $plugin_update_trans->last_checked ) ) {
		wp_update_plugins();
		$plugin_update_trans = get_site_transient( 'update_plugins' );
	}

	// Plugin-Header nur EINMAL parsen und direkt mit dem update_plugins-Transient abgleichen
	$all_plugins_raw  = get_plugins();
	$update_responses = ( is_object( $plugin_update_trans ) && ! empty( $plugin_update_trans->response ) && is_array( $plugin_update_trans->response ) )
		? $plugin_update_trans->response
		: array();

	$installed_plugins = array();
	$plugins_updates   = array();

	foreach ( $all_plugins_raw as $plugin_file => $plugin_data ) {
		$slug = strpos( $plugin_file, '/' ) !== false
			? dirname( $plugin_file )
			: basename( $plugin_file, '.php' );

		$name    = $plugin_data['Name'] ?? $slug;
		$version = $plugin_data['Version'] ?? '';
		$active  = is_plugin_active( $plugin_file );

		$installed_plugins[] = array(
			'slug'    => $slug,
			'plugin'  => $plugin_file,
			'name'    => $name,
			'version' => $version,
			'active'  => $active,
		);

		if ( isset( $update_responses[ $plugin_file ] ) && is_object( $update_responses[ $plugin_file ] ) ) {
			$upd_obj = $update_responses[ $plugin_file ];
			$new_ver = $upd_obj->new_version ?? '';
			if ( '' !== $new_ver && version_compare( $new_ver, $version, '>' ) ) {
				$plugins_updates[] = array(
					'slug'        => $slug,
					'plugin'      => $plugin_file,
					'name'        => $name,
					'version'     => $version,
					'new_version' => $new_ver,
					'active'      => $active,
					'icon_url'    => owpd_extract_update_icon_url( $upd_obj ),
					'tested'      => isset( $upd_obj->tested ) ? (string) $upd_obj->tested : '',
				);
			}
		}
	}

	$theme_update_trans = get_site_transient( 'update_themes' );
	if ( $force_refresh || ! is_object( $theme_update_trans ) || empty( $theme_update_trans->last_checked ) ) {
		wp_update_themes();
		$theme_update_trans = get_site_transient( 'update_themes' );
	}

	// Themes nur einmal erfassen und gegen update_themes-Transient abgleichen
	$all_themes_raw  = wp_get_themes();
	$theme_responses = ( is_object( $theme_update_trans ) && ! empty( $theme_update_trans->response ) && is_array( $theme_update_trans->response ) )
		? $theme_update_trans->response
		: array();

	$active_stylesheet = get_stylesheet();
	$active_template   = get_template();
	$installed_themes  = array();
	$themes_updates    = array();

	foreach ( $all_themes_raw as $theme_slug => $theme_obj ) {
		$slug_str   = (string) $theme_slug;
		$name       = (string) $theme_obj->get( 'Name' );
		$version    = (string) $theme_obj->get( 'Version' );
		$screenshot = (string) $theme_obj->get_screenshot();

		$installed_themes[] = array(
			'slug'    => $slug_str,
			'name'    => $name,
			'version' => $version,
			'active'  => ( $slug_str === $active_stylesheet || $slug_str === $active_template ),
		);

		if ( isset( $theme_responses[ $slug_str ] ) && is_array( $theme_responses[ $slug_str ] ) ) {
			$new_ver = $theme_responses[ $slug_str ]['new_version'] ?? '';
			if ( '' !== $new_ver && version_compare( $new_ver, $version, '>' ) ) {
				$themes_updates[] = array(
					'slug'        => $slug_str,
					'name'        => $name,
					'version'     => $version,
					'new_version' => $new_ver,
					'icon_url'    => $screenshot ? esc_url_raw( $screenshot ) : '',
				);
			}
		}
	}

	$translation_updates_raw = wp_get_translation_updates();
	$translations_updates    = array();
	foreach ( $translation_updates_raw as $tr ) {
		$translations_updates[] = array(
			'type'     => $tr->type ?? 'core',
			'slug'     => $tr->slug ?? '',
			'language' => $tr->language ?? '',
			'version'  => $tr->version ?? '',
		);
	}

	$active_theme   = wp_get_theme();
	$template_slug  = strtolower( (string) $active_theme->get_template() );
	$bricks_active  = ( 'bricks' === $template_slug );
	$bricks_version = '';

	if ( $bricks_active ) {
		$parent_theme   = $active_theme->parent() ? $active_theme->parent() : $active_theme;
		$bricks_version = (string) $parent_theme->get( 'Version' );
	}

	$payload = array(
		'status'               => 'ok',
		'owpd_version'         => OWPD_VERSION,
		'wp_version'           => get_bloginfo( 'version' ),
		'php_version'          => PHP_VERSION,
		'core_update'          => $core_update,
		'new_wp_version'       => $new_wp_ver,
		'plugins_count'        => count( $plugins_updates ),
		'plugins_updates'      => $plugins_updates,
		'installed_plugins'    => $installed_plugins,
		'themes_count'         => count( $themes_updates ),
		'themes_updates'       => $themes_updates,
		'installed_themes'     => $installed_themes,
		'translations_count'   => count( $translations_updates ),
		'translations_updates' => $translations_updates,
		'bricks_active'        => $bricks_active,
		'bricks_version'       => $bricks_version,
	);

	set_transient( $cache_key, $payload, 5 * MINUTE_IN_SECONDS );

	return rest_ensure_response( $payload );
}

```


---
## File: `companion-plugin/includes/updater.php`
```php
<?php
/**
 * OWPD Companion - Remote Core, Plugin, Theme & Translation Updater Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/updates/run', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_run_update',
		'permission_callback' => 'owpd_updater_permission_callback',
	) );
} );

/**
 * Berechtigungsprüfung für Remote Updates (Multisite: Super-Admin erforderlich).
 */
function owpd_updater_permission_callback( ?WP_REST_Request $request = null ) {
	if ( function_exists( 'owpd_check_super_admin_permission' ) ) {
		return owpd_check_super_admin_permission( $request );
	}
	return owpd_check_admin_permission( $request );
}

/**
 * Lädt die benötigten WordPress-Upgrader-Klassen und definiert den stillen Skin.
 */
function owpd_updater_load_dependencies() {
	require_once ABSPATH . 'wp-admin/includes/admin.php';
	require_once ABSPATH . 'wp-admin/includes/file.php';
	require_once ABSPATH . 'wp-admin/includes/plugin.php';
	require_once ABSPATH . 'wp-admin/includes/theme.php';
	require_once ABSPATH . 'wp-admin/includes/misc.php';
	require_once ABSPATH . 'wp-admin/includes/update.php';
	require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';

	if ( ! class_exists( 'OWPD_Silent_Upgrader_Skin' ) ) {
		class OWPD_Silent_Upgrader_Skin extends WP_Upgrader_Skin {
			public $messages = array();
			public $errors   = array();

			public function header() {}
			public function footer() {}

			public function feedback( $feedback, ...$args ) {
				if ( is_wp_error( $feedback ) ) {
					$this->errors[] = $feedback->get_error_message();
					return;
				}
				if ( is_string( $feedback ) && '' !== $feedback ) {
					if ( ! empty( $args ) ) {
						$feedback = vsprintf( $feedback, $args );
					}
					$this->messages[] = wp_strip_all_tags( $feedback );
				}
			}

			public function error( $errors ) {
				if ( is_wp_error( $errors ) ) {
					foreach ( $errors->get_error_messages() as $msg ) {
						$this->errors[] = wp_strip_all_tags( $msg );
					}
				} elseif ( is_string( $errors ) && '' !== $errors ) {
					$this->errors[] = wp_strip_all_tags( $errors );
				}
			}
		}
	}
}

/**
 * Führt genau ein Update (core | plugin | theme | translations) aus.
 */
function owpd_rest_run_update( WP_REST_Request $request ) {
	if ( function_exists( 'wp_is_file_mod_allowed' ) && ! wp_is_file_mod_allowed( 'owpd_remote_update' ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'file_mod_disallowed',
			'message' => 'File modifications are disabled on this WordPress site (DISALLOW_FILE_MODS).',
		), 403 );
	}

	$params = $request->get_json_params();
	if ( ! is_array( $params ) ) {
		$params = $request->get_params();
	}

	$type   = isset( $params['type'] ) ? sanitize_key( (string) $params['type'] ) : '';
	$target = isset( $params['target'] ) ? sanitize_text_field( (string) $params['target'] ) : '';

	if ( ! in_array( $type, array( 'core', 'plugin', 'theme', 'translations' ), true ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'invalid_type',
			'message' => 'Invalid update type. Allowed: core, plugin, theme, translations.',
		), 400 );
	}

	if ( function_exists( 'set_time_limit' ) ) {
		@set_time_limit( 300 );
	}

	owpd_updater_load_dependencies();

	// Output-Buffering als zusätzlicher Schutz, falls ein Drittanbieter-Hook etwas ausgibt
	ob_start();

	try {
		if ( 'plugin' === $type ) {
			if ( '' === $target || false !== strpos( $target, '..' ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'invalid_target',
					'message' => 'Invalid plugin target.',
				), 400 );
			}

			$all_plugins = get_plugins();
			if ( ! isset( $all_plugins[ $target ] ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'plugin_not_found',
					'message' => 'Plugin not found: ' . $target,
				), 404 );
			}

			$was_active         = is_plugin_active( $target );
			$was_network_active = is_multisite() && is_plugin_active_for_network( $target );

			// Sicherstellen, dass update_plugins vor dem Upgrade befüllt ist
			$current_trans = get_site_transient( 'update_plugins' );
			if ( ! is_object( $current_trans ) || empty( $current_trans->response ) ) {
				wp_update_plugins();
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Plugin_Upgrader( $skin );
			$result   = $upgrader->upgrade( $target );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Plugin update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			// Zuvor aktive Plugins wieder aktivieren (Plugin_Upgrader deaktiviert während des Austauschs)
			if ( ( $was_active || $was_network_active ) && ! is_plugin_active( $target ) ) {
				activate_plugin( $target, '', $was_network_active, true );
			}

			wp_clean_plugins_cache( true );
			delete_site_transient( 'update_plugins' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			$updated_plugins = get_plugins();
			$new_version     = $updated_plugins[ $target ]['Version'] ?? '';

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'plugin',
				'target'      => $target,
				'new_version' => $new_version,
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'theme' === $type ) {
			if ( '' === $target || false !== strpos( $target, '..' ) || false !== strpos( $target, '/' ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'invalid_target',
					'message' => 'Invalid theme slug.',
				), 400 );
			}

			$theme_obj = wp_get_theme( $target );
			if ( ! $theme_obj->exists() ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'theme_not_found',
					'message' => 'Theme not found: ' . $target,
				), 404 );
			}

			$current_trans = get_site_transient( 'update_themes' );
			if ( ! is_object( $current_trans ) || empty( $current_trans->response ) ) {
				wp_update_themes();
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Theme_Upgrader( $skin );
			$result   = $upgrader->upgrade( $target );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Theme update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			wp_clean_themes_cache( true );
			delete_site_transient( 'update_themes' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			$refreshed_theme = wp_get_theme( $target );
			$new_version     = $refreshed_theme->exists() ? (string) $refreshed_theme->get( 'Version' ) : '';

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'theme',
				'target'      => $target,
				'new_version' => $new_version,
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'core' === $type ) {
			wp_version_check( array(), true );
			$core_updates = get_site_transient( 'update_core' );
			$chosen_offer = null;

			if ( ! empty( $core_updates->updates ) && is_array( $core_updates->updates ) ) {
				foreach ( $core_updates->updates as $offer ) {
					if ( isset( $offer->response ) && 'upgrade' === $offer->response ) {
						$chosen_offer = $offer;
						break;
					}
				}
			}

			if ( ! $chosen_offer ) {
				delete_site_transient( 'update_core' );
				if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
					owpd_invalidate_status_cache();
				}
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'          => true,
					'type'        => 'core',
					'target'      => 'core',
					'new_version' => get_bloginfo( 'version' ),
					'messages'    => array( 'WordPress Core is already up to date.' ),
				), 200 );
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Core_Upgrader( $skin );
			$result   = $upgrader->upgrade( $chosen_offer );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'WordPress Core update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			delete_site_transient( 'update_core' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'core',
				'target'      => 'core',
				'new_version' => is_string( $result ) ? $result : ( $chosen_offer->current ?? '' ),
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'translations' === $type ) {
			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Language_Pack_Upgrader( $skin );
			$result   = $upgrader->bulk_upgrade();

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Translation update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			delete_site_transient( 'update_plugins' );
			delete_site_transient( 'update_themes' );
			delete_site_transient( 'update_core' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'translations',
				'target'      => 'translations',
				'new_version' => '',
				'messages'    => $skin->messages,
			), 200 );
		}
	} catch ( Throwable $e ) {
		if ( ob_get_level() > 0 ) {
			ob_end_clean();
		}
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'updater_exception',
			'message' => $e->getMessage(),
		), 500 );
	}

	if ( ob_get_level() > 0 ) {
		ob_end_clean();
	}
	return new WP_REST_Response( array( 'ok' => false, 'message' => 'Unhandled update request.' ), 400 );
}

```


---
## File: `companion-plugin/owpd-companion.php`
```php
<?php
/**
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version:     1.2.0
 * Author:      Ole Poetter
 * Author URI:  https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'OWPD_VERSION', '1.2.0' );
define( 'OWPD_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

// Module laden (filemanager früh laden, damit der Shutdown-Rollback-Handler aktiv ist)
require_once OWPD_PLUGIN_DIR . 'includes/auth.php';
require_once OWPD_PLUGIN_DIR . 'includes/pairing.php';
require_once OWPD_PLUGIN_DIR . 'includes/filemanager.php';
require_once OWPD_PLUGIN_DIR . 'includes/status.php';
require_once OWPD_PLUGIN_DIR . 'includes/updater.php';
require_once OWPD_PLUGIN_DIR . 'includes/login.php';
require_once OWPD_PLUGIN_DIR . 'includes/backup.php';

// GitHub Release Daten gecacht abrufen (6 Stunden Transient)
function owpd_get_latest_github_release() {
	$cache_key = 'owpd_github_latest_release';
	$cached    = get_site_transient( $cache_key );
	if ( is_array( $cached ) ) {
		return $cached;
	}

	$response = wp_remote_get(
		'https://api.github.com/repos/olpo24/OWPD/releases/latest',
		array(
			'timeout' => 10,
			'headers' => array(
				'Accept'     => 'application/vnd.github+json',
				'User-Agent' => 'OWPD-Companion/' . OWPD_VERSION,
			),
		)
	);

	if ( is_wp_error( $response ) || 200 !== wp_remote_retrieve_response_code( $response ) ) {
		// Bei API-Fehler 15 Minuten negativ cachen, damit das WP-Backend nicht ausgebremst wird
		set_site_transient( $cache_key, array( 'error' => true ), 15 * MINUTE_IN_SECONDS );
		return array( 'error' => true );
	}

	$data = json_decode( wp_remote_retrieve_body( $response ), true );
	if ( empty( $data['tag_name'] ) || empty( $data['assets'] ) || ! is_array( $data['assets'] ) ) {
		set_site_transient( $cache_key, array( 'error' => true ), 15 * MINUTE_IN_SECONDS );
		return array( 'error' => true );
	}

	$zip_url = '';
	foreach ( $data['assets'] as $asset ) {
		if ( isset( $asset['name'], $asset['browser_download_url'] ) && 'owpd-companion.zip' === $asset['name'] ) {
			$zip_url = esc_url_raw( $asset['browser_download_url'] );
			break;
		}
	}

	$release = array(
		'version'      => ltrim( (string) $data['tag_name'], 'vV' ),
		'zip_url'      => $zip_url,
		'published_at' => $data['published_at'] ?? '',
		'changelog'    => $data['body'] ?? '',
		'html_url'     => $data['html_url'] ?? 'https://github.com/olpo24/OWPD/releases',
	);

	set_site_transient( $cache_key, $release, 6 * HOUR_IN_SECONDS );
	return $release;
}

// 1. Update-Check in WordPress einhängen
add_filter( 'pre_set_site_transient_update_plugins', function ( $transient ) {
	if ( empty( $transient->checked ) ) {
		return $transient;
	}

	$release = owpd_get_latest_github_release();
	if ( ! empty( $release['error'] ) || empty( $release['version'] ) || empty( $release['zip_url'] ) ) {
		return $transient;
	}

	if ( version_compare( $release['version'], OWPD_VERSION, '>' ) ) {
		$plugin_slug = plugin_basename( __FILE__ ); // z. B. owpd-companion/owpd-companion.php

		$transient->response[ $plugin_slug ] = (object) array(
			'slug'        => 'owpd-companion',
			'plugin'      => $plugin_slug,
			'new_version' => $release['version'],
			'url'         => $release['html_url'],
			'package'     => $release['zip_url'],
			'icons'       => array(
				'svg' => 'https://raw.githubusercontent.com/olpo24/OWPD/main/companion-plugin/assets/icon-256x256.svg',
				'1x'  => 'https://raw.githubusercontent.com/olpo24/OWPD/main/companion-plugin/assets/icon-128x128.png',
			),
		);
	}

	return $transient;
} );

// 2. Plugin-Details-Modal ("Details anzeigen") im WP-Backend befüllen
add_filter( 'plugins_api', function ( $result, $action, $args ) {
	if ( 'plugin_information' !== $action || empty( $args->slug ) || 'owpd-companion' !== $args->slug ) {
		return $result;
	}

	$release = owpd_get_latest_github_release();
	if ( ! empty( $release['error'] ) ) {
		return $result;
	}

	return (object) array(
		'name'          => 'OWPD Companion',
		'slug'          => 'owpd-companion',
		'version'       => $release['version'],
		'author'        => '<a href="https://olpo.de">Ole Poetter</a>',
		'homepage'      => 'https://owpd.olpo.de',
		'last_updated'  => $release['published_at'],
		'download_link' => $release['zip_url'],
		'sections'      => array(
			'description' => 'Lightweight modular REST API companion for Olpo\'s WordPressDock (OWPD) browser extension.',
			'changelog'   => nl2br( esc_html( $release['changelog'] ) ),
		),
	);
}, 10, 3 );

// 3. Cache leeren, wenn unter "Aktualisierungen -> Erneut prüfen" geklickt wird
add_action( 'load-update-core.php', function () {
	if ( isset( $_GET['force-check'] ) ) {
		delete_site_transient( 'owpd_github_latest_release' );
	}
} );

// 4. Stellt sicher, dass der entpackte Plugin-Ordner beim Update immer exakt "owpd-companion" heißt
add_filter( 'upgrader_source_selection', function ( $source, $remote_source, $upgrader, $hook_extra ) {
	if ( empty( $hook_extra['plugin'] ) || plugin_basename( __FILE__ ) !== $hook_extra['plugin'] ) {
		return $source;
	}

	global $wp_filesystem;
	$corrected_source = trailingslashit( $remote_source ) . 'owpd-companion/';

	if ( $source !== $corrected_source && $wp_filesystem && $wp_filesystem->move( $source, $corrected_source ) ) {
		return $corrected_source;
	}

	return $source;
}, 10, 4 );

```


---
## File: `extension/_locales/de/messages.json`
```json
{
  "_meta": {
    "message": "OWPD - Olpo's WordPressDock | Version: 1.2.0 | Author: Ole Poetter (https://olpo.de)"
  },
  "extName": {
    "message": "Olpo's WordPressDock"
  },
  "extDescription": {
    "message": "Verwalte dein Wordpress Installationen im Browser."
  },
  "actionTitle": {
    "message": "Olpo's WordPressDock öffnen"
  },
  "toggleTheme": {
    "message": "Theme wechseln"
  },
  "refreshAll": {
    "message": "Alle prüfen"
  },
  "openDashboard": {
    "message": "Dashboard ↗"
  },
  "backToDashboard": {
    "message": "← Zurück zur Übersicht"
  },
  "searchPlaceholder": {
    "message": "Installation suchen..."
  },
  "dashboardSearchPlaceholder": {
    "message": "Nach Name, URL, Kategorie oder Notiz suchen..."
  },
  "emptyDock": {
    "message": "Noch keine WordPress-Seiten im Dock."
  },
  "createInDashboard": {
    "message": "Im Dashboard anlegen"
  },
  "statusOnline": {
    "message": "Online"
  },
  "statusAuthError": {
    "message": "Auth-Fehler"
  },
  "statusOffline": {
    "message": "Offline"
  },
  "statusUnchecked": {
    "message": "Ungeprüft"
  },
  "updateSingle": {
    "message": "1 Update"
  },
  "updatePlural": {
    "message": "$COUNT$ Updates",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "upToDate": {
    "message": "Aktuell"
  },
  "oneClickLogin": {
    "message": "1-Click Login"
  },
  "loginShort": {
    "message": "Login"
  },
  "adminShort": {
    "message": "Admin"
  },
  "plugins": {
    "message": "Plugins"
  },
  "updates": {
    "message": "Updates"
  },
  "detailsArrow": {
    "message": "Details →"
  },
  "detailsAndUpdates": {
    "message": "Details & Updates"
  },
  "activeTabDetected": {
    "message": "Aktiver Tab erkannt"
  },
  "bricksEditor": {
    "message": "Bricks Editor"
  },
  "tokenLoading": {
    "message": "Token..."
  },
  "loginFailed": {
    "message": "1-Click-Login fehlgeschlagen ($ERROR$). Prüfe OWPD Companion & Application Password.",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "navAll": {
    "message": "Alle Installationen"
  },
  "navUpdates": {
    "message": "Mit Updates"
  },
  "navVulnerable": {
    "message": "Mit Sicherheitslücken"
  },
  "navOffline": {
    "message": "Offline / Fehler"
  },
  "exportJson": {
    "message": "JSON Exportieren"
  },
  "importJson": {
    "message": "JSON Importieren"
  },
  "checkAllNow": {
    "message": "↻ Alle jetzt prüfen"
  },
  "checkingAll": {
    "message": "Prüfe alle..."
  },
  "addNewSite": {
    "message": "+ Neue WordPress-Seite"
  },
  "statTotal": {
    "message": "Installationen gesamt"
  },
  "statOnline": {
    "message": "Online erreichbar"
  },
  "statUpdates": {
    "message": "Ausstehende Updates"
  },
  "statVulnerabilities": {
    "message": "Sicherheitslücken"
  },
  "noMatchingSites": {
    "message": "Keine passenden Installationen gefunden."
  },
  "modalNewSite": {
    "message": "Neue WordPress-Installation"
  },
  "modalClose": {
    "message": "✕ Schließen"
  },
  "labelName": {
    "message": "Projekt- / Seitenname *"
  },
  "placeholderName": {
    "message": "z. B. bricks-index.de"
  },
  "labelCategory": {
    "message": "Kategorie / Tag"
  },
  "placeholderCategory": {
    "message": "z. B. Eigenes Projekt, Kunde, Staging"
  },
  "labelUrl": {
    "message": "WordPress-URL *"
  },
  "labelUsername": {
    "message": "WP-Benutzername (für OWPD Companion)"
  },
  "labelAppPassword": {
    "message": "WordPress Application Password"
  },
  "labelNotes": {
    "message": "Notizen (Hoster, Besonderheiten, Aufgaben)"
  },
  "placeholderNotes": {
    "message": "z. B. Netcup Webhosting, Bricks Builder + MetaBox"
  },
  "deleteSite": {
    "message": "Installation löschen"
  },
  "confirmDelete": {
    "message": "Diese WordPress-Installation wirklich entfernen?"
  },
  "testStatusNow": {
    "message": "Status jetzt testen"
  },
  "testingStatus": {
    "message": "Prüfe..."
  },
  "save": {
    "message": "Speichern"
  },
  "pendingUpdatesTitle": {
    "message": "Ausstehende Updates"
  },
  "lastCheck": {
    "message": "Letzter Check: $DATE$",
    "placeholders": {
      "date": {
        "content": "$1"
      }
    }
  },
  "allUpToDateMsg": {
    "message": "✓ Alle Plugins, Themes und Core sind auf dem neuesten Stand."
  },
  "companionHint": {
    "message": "Hinweis: Hinterlege Benutzername + Application Password (und installiere owpd-companion.php auf der WP-Seite), um Live-Updates, Security-Audits und 1-Click-Login freizuschalten."
  },
  "securityAuditTitle": {
    "message": "Sicherheit & Schwachstellen"
  },
  "securityProTeaserDesc": {
    "message": "Prüfe WordPress Core, alle installierten Plugins und Themes automatisch gegen die WPVulnerability-Datenbank (CVE & CVSS-Scores)."
  },
  "securityUnlockBtn": {
    "message": "Security-Audit freischalten"
  },
  "securityNeverScanned": {
    "message": "Noch nicht geprüft"
  },
  "securityRequiresCompanion": {
    "message": "Companion benötigt"
  },
  "securityNoVulnsShort": {
    "message": "0 Lücken · Sicher"
  },
  "vulnSingle": {
    "message": "1 Sicherheitslücke"
  },
  "vulnPlural": {
    "message": "$COUNT$ Sicherheitslücken",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "vulnShort": {
    "message": "Lücken"
  },
  "securityFixedIn": {
    "message": "Behoben in $VER$",
    "placeholders": {
      "ver": {
        "content": "$1"
      }
    }
  },
  "securityNoPatch": {
    "message": "Kein Patch verfügbar"
  },
  "securityScanNowBtn": {
    "message": "Jetzt prüfen"
  },
  "securityScanning": {
    "message": "Prüfe..."
  },
  "securityCompanionMissingHint": {
    "message": "Verbinde OWPD Companion mit einem Application Password, um Schwachstellen-Scans durchzuführen."
  },
  "securityAllCleanMsg": {
    "message": "Keine bekannten Sicherheitslücken in Core, Plugins oder Themes gefunden (Quelle: WPVulnerability)."
  },
  "securityReadyHint": {
    "message": "Klicke auf „Jetzt prüfen“, um installierte Komponenten gegen WPVulnerability abzugleichen."
  },
  "securityScanCompleteToast": {
    "message": "Security-Audit erfolgreich abgeschlossen."
  },
  "securityScanFailedToast": {
    "message": "Security-Scan fehlgeschlagen."
  },
  "backupSectionTitle": {
    "message": "Backups"
  },
  "backupDbBtn": {
    "message": "Database (.sql.gz)"
  },
  "backupFilesBtn": {
    "message": "Files (.zip)"
  },
  "backupDbRunningBtn": {
    "message": "Database läuft…"
  },
  "backupFilesRunningBtn": {
    "message": "Files läuft…"
  },
  "backupAuthHint": {
    "message": "Hinterlege WP-Benutzername & Application Password, um Backups zu starten."
  },
  "backupModuleMissing": {
    "message": "Backup-Modul (js/backup.js) wurde nicht geladen."
  },
  "backupCannotDeleteRunning": {
    "message": "Für diese Site läuft gerade noch ein Backup."
  },
  "backupTopbarPillTitle": {
    "message": "Klicken, um zur Site-Detailansicht zu wechseln"
  },
  "backupTopbarDone": {
    "message": "✓ Backup ($TYPE$) fertig: $SITE$",
    "placeholders": {
      "type": {
        "content": "$1"
      },
      "site": {
        "content": "$2"
      }
    }
  },
  "backupTopbarError": {
    "message": "✕ Backup ($TYPE$) fehlgeschlagen: $SITE$",
    "placeholders": {
      "type": {
        "content": "$1"
      },
      "site": {
        "content": "$2"
      }
    }
  },
  "backupStartDb": {
    "message": "Erstelle Datenbank-Dump (.sql.gz) auf dem Server…"
  },
  "backupStartFiles": {
    "message": "Scanne Dateisystem unter wp-content…"
  },
  "backupPhaseDumping": {
    "message": "Datenbank wird auf dem Server exportiert & komprimiert…"
  },
  "backupPhaseScanning": {
    "message": "Dateiliste unter wp-content wird erfasst…"
  },
  "backupPhaseArchiving": {
    "message": "ZIP wird gepackt: $PROCESSED$ / $TOTAL$ Dateien…",
    "placeholders": {
      "processed": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      }
    }
  },
  "backupPhaseDownloadingPct": {
    "message": "Download läuft: $LOADED$ / $TOTAL$ ($PCT$%)…",
    "placeholders": {
      "loaded": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      },
      "pct": {
        "content": "$3"
      }
    }
  },
  "backupPhaseDownloadingBytes": {
    "message": "Download läuft: $LOADED$ empfangen…",
    "placeholders": {
      "loaded": {
        "content": "$1"
      }
    }
  },
  "backupPhaseConnecting": {
    "message": "Verbinde mit Server für Datei-Download…"
  },
  "backupPhaseDone": {
    "message": "✓ Backup erfolgreich heruntergeladen und auf dem Server bereinigt."
  },
  "backupPhaseDoneSize": {
    "message": "✓ Backup erfolgreich heruntergeladen ($SIZE$) und auf dem Server bereinigt.",
    "placeholders": {
      "size": {
        "content": "$1"
      }
    }
  },
  "backupPhaseError": {
    "message": "Fehler: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "backupDbSuccessToast": {
    "message": "Database-Backup (.sql.gz) abgeschlossen."
  },
  "backupFilesSuccessToast": {
    "message": "Files-Backup (.zip) abgeschlossen."
  },
  "backupFailedToast": {
    "message": "Backup fehlgeschlagen: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "fmTitle": {
    "message": "Dateimanager & Code-Editor"
  },
  "fmProTeaserDesc": {
    "message": "Durchsuche WordPress-Dateien und bearbeite PHP, JS, CSS oder JSON direkt mit automatischer PHP-Syntaxprüfung und Auto-Rollback-Schutz."
  },
  "fmUnlockBtn": {
    "message": "Dateimanager freischalten"
  },
  "fmOpenBtn": {
    "message": "Dateimanager öffnen"
  },
  "fmCloseBtn": {
    "message": "Dateimanager schließen"
  },
  "fmAuthHint": {
    "message": "WP-Benutzername & Anwendungspasswort eingeben, um Dateien zu durchsuchen und zu bearbeiten."
  },
  "fmNoFileSelected": {
    "message": "Datei links im Baum auswählen…"
  },
  "fmCriticalBadge": {
    "message": "Kritische Datei"
  },
  "fmRollbackBtn": {
    "message": "Rollback"
  },
  "fmSaveBtn": {
    "message": "Datei speichern"
  },
  "fmSavingBtn": {
    "message": "Speichere…"
  },
  "fmEditorPlaceholder": {
    "message": "Bearbeitbare Datei (.php, .js, .css, .json, .html, .log, .htaccess) zum Ansehen oder Bearbeiten auswählen…"
  },
  "fmReadyStatus": {
    "message": "PHP-Syntaxprüfung & Auto-Rollback aktiv."
  },
  "fmLoadingDir": {
    "message": "Lade Verzeichnis…"
  },
  "fmEmptyDir": {
    "message": "Verzeichnis ist leer."
  },
  "fmLoadingFile": {
    "message": "Lade Datei…"
  },
  "fmCriticalLoadedHint": {
    "message": "Kritische Datei: Bestätigung vor dem Speichern erforderlich."
  },
  "fmCriticalConfirmDialog": {
    "message": "SICHERHEITSWARNUNG: \"$FILE$\" ist eine kritische WordPress-Systemdatei. Fehlerhafte Änderungen können die gesamte Website lahmlegen. Möchtest du diese Datei wirklich entsperren und speichern?",
    "placeholders": {
      "file": {
        "content": "$1",
        "example": "wp-config.php"
      }
    }
  },
  "fmDiscardChangesConfirm": {
    "message": "Es gibt ungespeicherte Änderungen. Änderungen verwerfen und Datei wechseln?"
  },
  "fmSavingStatus": {
    "message": "Prüfe Syntax & speichere Datei…"
  },
  "fmVerifyingPhpStatus": {
    "message": "Prüfe WordPress-Status nach PHP-Speicherung…"
  },
  "fmSavedWithLint": {
    "message": "✓ Gespeichert (PHP-Syntax geprüft & Backup erstellt)."
  },
  "fmSavedSuccess": {
    "message": "✓ Datei gespeichert & Sicherheitskopie erstellt."
  },
  "fmFatalDetectedRollback": {
    "message": "PHP-Fehler erkannt! Automatischer Rollback wird ausgelöst…"
  },
  "fmAutoRollbackDone": {
    "message": "Auto-Rollback hat die vorherige funktionierende Version wiederhergestellt."
  },
  "fmAutoRollbackServerHandled": {
    "message": "Server-Shutdown-Handler hat den Rollback ausgelöst."
  },
  "fmRollbackConfirm": {
    "message": "Vorherige Version dieser Datei wiederherstellen?"
  },
  "fmRollbackSuccess": {
    "message": "✓ Vorherige Version wiederhergestellt."
  },
  "notifVulnTitle": {
    "message": "OWPD Security-Warnung: $SITE$",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifVulnBodySingle": {
    "message": "Für $SITE$ wurde 1 Sicherheitslücke erkannt. Klicken, um Details zu prüfen.",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifVulnBodyPlural": {
    "message": "Für $SITE$ wurden $COUNT$ Sicherheitslücken erkannt. Klicken, um Details zu prüfen.",
    "placeholders": {
      "site": {
        "content": "$1"
      },
      "count": {
        "content": "$2"
      }
    }
  },
  "importSuccess": {
    "message": "$COUNT$ Installationen importiert.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "importFailed": {
    "message": "Import fehlgeschlagen: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "invalidFormat": {
    "message": "Ungültiges JSON-Format"
  },
  "navSettings": {
    "message": "Einstellungen"
  },
  "settingsTitle": {
    "message": "Darstellung & Einstellungen"
  },
  "settingsThemeMode": {
    "message": "Farbmodus"
  },
  "theme_system": {
    "message": "System"
  },
  "theme_light": {
    "message": "Hell"
  },
  "theme_dark": {
    "message": "Dunkel"
  },
  "settingsAccentColor": {
    "message": "Primäre Akzentfarbe"
  },
  "accentOrange": {
    "message": "Signal Orange"
  },
  "accentCobalt": {
    "message": "Electric Cobalt"
  },
  "accentEmerald": {
    "message": "Emerald Terminal"
  },
  "accentAmber": {
    "message": "Amber Volt"
  },
  "accentViolet": {
    "message": "Hyper Violet"
  },
  "accentCrimson": {
    "message": "Crimson Pulse"
  },
  "settingsNotifications": {
    "message": "Desktop-Benachrichtigungen"
  },
  "notifyOfflineLabel": {
    "message": "Benachrichtigen, wenn eine Seite offline geht"
  },
  "notifyOfflineDesc": {
    "message": "Sendet eine Systemmeldung, sobald eine Seite nicht mehr erreichbar ist oder einen Fehler liefert."
  },
  "notifyUpdatesLabel": {
    "message": "Bei neuen Updates benachrichtigen"
  },
  "notifyUpdatesDesc": {
    "message": "Zeigt die Anzahl ausstehender Core-, Plugin- oder Theme-Updates an."
  },
  "notifOfflineTitle": {
    "message": "OWPD Warnung: $SITE$ offline",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifOfflineBody": {
    "message": "$URL$ ist aktuell nicht erreichbar. Klicken, um Details zu öffnen.",
    "placeholders": {
      "url": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesTitle": {
    "message": "OWPD Updates: $SITE$",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesBodySingle": {
    "message": "Für $SITE$ ist 1 neues Update verfügbar.",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesBodyPlural": {
    "message": "Für $SITE$ sind $COUNT$ Updates verfügbar.",
    "placeholders": {
      "site": {
        "content": "$1"
      },
      "count": {
        "content": "$2"
      }
    }
  },
  "settingsLicenseTitle": {
    "message": "Lizenz & Membership"
  },
  "licensePlaceholder": {
    "message": "OWPD-XXXX-XXXX-XXXX-XXXX"
  },
  "licenseActivateBtn": {
    "message": "Aktivieren"
  },
  "licenseRefreshBtn": {
    "message": "↻ Aktualisieren"
  },
  "licenseRemoveBtn": {
    "message": "Entfernen"
  },
  "licenseFreeTitle": {
    "message": "Tarif: OWPD Free (max. 3 Instanzen)"
  },
  "licenseFreeDesc": {
    "message": "Erweitere OWPD mit einer monatlichen Ko-fi Membership auf Pro (6 Instanzen + Backups & Security-Audit) oder Ultimate (Unbegrenzt + alle Pro-Features)."
  },
  "licenseActivePrefix": {
    "message": "● Aktiv: OWPD"
  },
  "licenseLimitLabel": {
    "message": "Instanz-Limit"
  },
  "licenseUnlimited": {
    "message": "Unbegrenzt"
  },
  "licenseSitesUnit": {
    "message": "Instanzen"
  },
  "licenseDevicesLabel": {
    "message": "Geräte"
  },
  "licenseActiveUntil": {
    "message": "Aktiv bis"
  },
  "licenseMonthlySub": {
    "message": "monatliche Ko-fi Membership"
  },
  "licenseLifetime": {
    "message": "Unbegrenzte Lizenz"
  },
  "licenseUpgradePrompt": {
    "message": "ist ab OWPD $PLAN$ verfügbar. Aktiviere deine Lizenz unter Einstellungen.",
    "placeholders": {
      "plan": {
        "content": "$1"
      }
    }
  },
  "licenseActivatedToast": {
    "message": "OWPD $PLAN$ erfolgreich aktiviert!",
    "placeholders": {
      "plan": {
        "content": "$1"
      }
    }
  },
  "licenseRefreshedToast": {
    "message": "Lizenzstatus erfolgreich aktualisiert."
  },
  "licenseRemovedToast": {
    "message": "Lizenz auf diesem Gerät entfernt (Free-Modus)."
  },
  "licenseLimitReachedToast": {
    "message": "Limit erreicht ($USED$/$MAX$). Upgrade auf OWPD $PLAN$ für weitere Websites.",
    "placeholders": {
      "used": {
        "content": "$1"
      },
      "max": {
        "content": "$2"
      },
      "plan": {
        "content": "$3"
      }
    }
  },
  "expandSidebar": {
    "message": "Sidebar aufklappen"
  },
  "collapseSidebar": {
    "message": "Sidebar einklappen"
  },
  "detailNavMonitor": {
    "message": "Überwachen"
  },
  "detailNavData": {
    "message": "Daten und Dateien"
  },
  "detailNavConfig": {
    "message": "Konfiguration"
  },
  "detailTabOverview": {
    "message": "Übersicht"
  },
  "detailTabUpdates": {
    "message": "Updates"
  },
  "detailTabSecurity": {
    "message": "Sicherheit"
  },
  "detailTabBackups": {
    "message": "Backups"
  },
  "detailTabFiles": {
    "message": "Dateien"
  },
  "detailTabSettings": {
    "message": "Einstellungen"
  },
  "detailOverviewTitle": {
    "message": "Installations-Übersicht"
  },
  "edit": {
    "message": "Bearbeiten"
  },
  "noNotesHint": {
    "message": "Keine Notizen hinterlegt."
  },
  "backupSectionDesc": {
    "message": "Erstelle bei Bedarf einen komprimierten Datenbank-Dump (.sql.gz) oder ein vollständiges Archiv von wp-content (.zip). Temporäre Dateien werden nach dem Download automatisch vom Server entfernt."
  },
  "footerLicenseNote": {
    "message": "MIT-Lizenz (Companion: GPL-2.0+)"
  },
  "footerTerms": {
    "message": "AGB / EULA"
  },
  "footerPrivacy": {
    "message": "Datenschutz"
  },
  "footerImprint": {
    "message": "Impressum"
  },
  "updCardSubtitle": {
    "message": "Einzelne Updates sind im Free-Tarif enthalten · Mehrfachauswahl & Sammel-Updates ab OWPD Pro."
  },
  "updBatchEverything": {
    "message": "Alle $COUNT$ Updates ausführen",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updSectionCore": {
    "message": "WordPress Core"
  },
  "updSectionPlugins": {
    "message": "Plugins"
  },
  "updSectionThemes": {
    "message": "Themes"
  },
  "updSectionTranslations": {
    "message": "Übersetzungen"
  },
  "updBatchCore": {
    "message": "WordPress aktualisieren"
  },
  "updBatchPluginsAll": {
    "message": "Alle Plugins aktualisieren ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchPluginsSelected": {
    "message": "Ausgewählte Plugins aktualisieren ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchThemesAll": {
    "message": "Alle Themes aktualisieren ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchThemesSelected": {
    "message": "Ausgewählte Themes aktualisieren ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchTranslations": {
    "message": "Übersetzungen aktualisieren ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updSelectAll": {
    "message": "Alle auswählen"
  },
  "updSelectedCount": {
    "message": "$SELECTED$ / $TOTAL$ ausgewählt",
    "placeholders": {
      "selected": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      }
    }
  },
  "updActionSingle": {
    "message": "Aktualisieren"
  },
  "updActionUpdating": {
    "message": "Aktualisiere…"
  },
  "updActionDone": {
    "message": "Aktualisiert"
  },
  "updTestedWithWp": {
    "message": "Kompatibel mit WP $VER$",
    "placeholders": {
      "ver": {
        "content": "$1"
      }
    }
  },
  "updProFeatureHint": {
    "message": "Mehrfachauswahl & Sammel-Updates sind ab OWPD Pro verfügbar."
  },
  "updSuccessToast": {
    "message": "✓ $COUNT$ Update(s) erfolgreich installiert.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updPartialErrorToast": {
    "message": "$OK$ aktualisiert, $FAIL$ fehlgeschlagen.",
    "placeholders": {
      "ok": {
        "content": "$1"
      },
      "fail": {
        "content": "$2"
      }
    }
  },
  "updCompanionVersionHint": {
    "message": "Bitte aktualisiere das OWPD Companion Plugin auf dieser Website, um Remote Updates zu nutzen."
  },
  "updRunningGuardMsg": {
    "message": "Es laufen aktuell Remote Updates. Möchtest du die Seite wirklich verlassen?"
  },
  "updProgressStep": {
    "message": "Aktualisiere ($CURRENT$ / $TOTAL$): $ITEM$…",
    "placeholders": {
      "current": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      },
      "item": {
        "content": "$3"
      }
    }
  },
  "updProgressSyncing": {
    "message": "Updates installiert – aktualisiere Seitenstatus & Sicherheits-Check…"
  },
  "updProgressDone": {
    "message": "✓ Alle $COUNT$ Update(s) erfolgreich abgeschlossen.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updProgressPartial": {
    "message": "⚠ $OK$ aktualisiert, $ERR$ fehlgeschlagen.",
    "placeholders": {
      "ok": {
        "content": "$1"
      },
      "err": {
        "content": "$2"
      }
    }
  },
  "updProgressFailed": {
    "message": "✕ Update fehlgeschlagen."
  },
  "updActionQueued": {
    "message": "In Warteschlange"
  }
}

```


---
## File: `extension/_locales/en/messages.json`
```json
{
  "_meta": {
    "message": "OWPD - Olpo's WordPressDock | Version: 1.2.0 | Author: Ole Poetter (https://olpo.de)"
  },
  "extName": {
    "message": "Olpo's WordPressDock"
  },
  "extDescription": {
    "message": "Manage your Wordpress installations in the browser."
  },
  "actionTitle": {
    "message": "Open Olpo's WordPressDock"
  },
  "toggleTheme": {
    "message": "Toggle theme"
  },
  "refreshAll": {
    "message": "Check all"
  },
  "openDashboard": {
    "message": "Dashboard ↗"
  },
  "backToDashboard": {
    "message": "← Back to Dashboard"
  },
  "searchPlaceholder": {
    "message": "Search installation..."
  },
  "dashboardSearchPlaceholder": {
    "message": "Search by name, URL, category, or notes..."
  },
  "emptyDock": {
    "message": "No WordPress sites in your dock yet."
  },
  "createInDashboard": {
    "message": "Add in Dashboard"
  },
  "statusOnline": {
    "message": "Online"
  },
  "statusAuthError": {
    "message": "Auth Error"
  },
  "statusOffline": {
    "message": "Offline"
  },
  "statusUnchecked": {
    "message": "Unchecked"
  },
  "updateSingle": {
    "message": "1 Update"
  },
  "updatePlural": {
    "message": "$COUNT$ Updates",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "upToDate": {
    "message": "Up to date"
  },
  "oneClickLogin": {
    "message": "1-Click Login"
  },
  "loginShort": {
    "message": "Login"
  },
  "adminShort": {
    "message": "Admin"
  },
  "plugins": {
    "message": "Plugins"
  },
  "updates": {
    "message": "Updates"
  },
  "detailsArrow": {
    "message": "Details →"
  },
  "detailsAndUpdates": {
    "message": "Details & Updates"
  },
  "activeTabDetected": {
    "message": "Active tab detected"
  },
  "bricksEditor": {
    "message": "Bricks Editor"
  },
  "tokenLoading": {
    "message": "Token..."
  },
  "loginFailed": {
    "message": "1-Click login failed ($ERROR$). Check OWPD Companion & Application Password.",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "navAll": {
    "message": "All Installations"
  },
  "navUpdates": {
    "message": "With Updates"
  },
  "navVulnerable": {
    "message": "With Vulnerabilities"
  },
  "navOffline": {
    "message": "Offline / Errors"
  },
  "exportJson": {
    "message": "Export JSON"
  },
  "importJson": {
    "message": "Import JSON"
  },
  "checkAllNow": {
    "message": "↻ Check all now"
  },
  "checkingAll": {
    "message": "Checking all..."
  },
  "addNewSite": {
    "message": "+ New WordPress Site"
  },
  "statTotal": {
    "message": "Total Installations"
  },
  "statOnline": {
    "message": "Online & Reachable"
  },
  "statUpdates": {
    "message": "Pending Updates"
  },
  "statVulnerabilities": {
    "message": "Security Alerts"
  },
  "noMatchingSites": {
    "message": "No matching installations found."
  },
  "modalNewSite": {
    "message": "New WordPress Installation"
  },
  "modalClose": {
    "message": "✕ Close"
  },
  "labelName": {
    "message": "Project / Site Name *"
  },
  "placeholderName": {
    "message": "e.g. bricks-index.de"
  },
  "labelCategory": {
    "message": "Category / Tag"
  },
  "placeholderCategory": {
    "message": "e.g. Own Project, Client, Staging"
  },
  "labelUrl": {
    "message": "WordPress URL *"
  },
  "labelUsername": {
    "message": "WP Username (for OWPD Companion)"
  },
  "labelAppPassword": {
    "message": "WordPress Application Password"
  },
  "labelNotes": {
    "message": "Notes (Host, specifics, tasks)"
  },
  "placeholderNotes": {
    "message": "e.g. Netcup Webhosting, Bricks Builder + MetaBox"
  },
  "deleteSite": {
    "message": "Delete installation"
  },
  "confirmDelete": {
    "message": "Really remove this WordPress installation?"
  },
  "testStatusNow": {
    "message": "Test status now"
  },
  "testingStatus": {
    "message": "Checking..."
  },
  "save": {
    "message": "Save"
  },
  "pendingUpdatesTitle": {
    "message": "Pending Updates"
  },
  "lastCheck": {
    "message": "Last check: $DATE$",
    "placeholders": {
      "date": {
        "content": "$1"
      }
    }
  },
  "allUpToDateMsg": {
    "message": "✓ All plugins, themes, and core are up to date."
  },
  "companionHint": {
    "message": "Note: Enter Username + Application Password (and install owpd-companion.php on the WP site) to unlock live plugin/core updates, security audits, and 1-Click Login."
  },
  "securityAuditTitle": {
    "message": "Security & Vulnerabilities"
  },
  "securityProTeaserDesc": {
    "message": "Automatically scan WordPress Core, all installed plugins, and themes against the WPVulnerability database (CVE & CVSS scores)."
  },
  "securityUnlockBtn": {
    "message": "Unlock Security Audit"
  },
  "securityNeverScanned": {
    "message": "Not scanned yet"
  },
  "securityRequiresCompanion": {
    "message": "Companion required"
  },
  "securityNoVulnsShort": {
    "message": "0 Vulns · Secure"
  },
  "vulnSingle": {
    "message": "1 Vulnerability"
  },
  "vulnPlural": {
    "message": "$COUNT$ Vulnerabilities",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "vulnShort": {
    "message": "Vulns"
  },
  "securityFixedIn": {
    "message": "Fixed in $VER$",
    "placeholders": {
      "ver": {
        "content": "$1"
      }
    }
  },
  "securityNoPatch": {
    "message": "No patch available"
  },
  "securityScanNowBtn": {
    "message": "Scan now"
  },
  "securityScanning": {
    "message": "Scanning..."
  },
  "securityCompanionMissingHint": {
    "message": "Connect OWPD Companion with an Application Password to run vulnerability scans."
  },
  "securityAllCleanMsg": {
    "message": "No known vulnerabilities found in Core, Plugins, or Themes (Source: WPVulnerability)."
  },
  "securityReadyHint": {
    "message": "Click \"Scan now\" to check installed components against WPVulnerability."
  },
  "securityScanCompleteToast": {
    "message": "Security audit completed."
  },
  "securityScanFailedToast": {
    "message": "Security scan failed."
  },
  "backupSectionTitle": {
    "message": "Backups"
  },
  "backupDbBtn": {
    "message": "Database (.sql.gz)"
  },
  "backupFilesBtn": {
    "message": "Files (.zip)"
  },
  "backupDbRunningBtn": {
    "message": "Database running…"
  },
  "backupFilesRunningBtn": {
    "message": "Files running…"
  },
  "backupAuthHint": {
    "message": "Enter WP Username & Application Password to start backups."
  },
  "backupModuleMissing": {
    "message": "Backup module (js/backup.js) could not be loaded."
  },
  "backupCannotDeleteRunning": {
    "message": "A backup is currently running for this site."
  },
  "backupTopbarPillTitle": {
    "message": "Click to open site details"
  },
  "backupTopbarDone": {
    "message": "✓ Backup ($TYPE$) finished: $SITE$",
    "placeholders": {
      "type": {
        "content": "$1"
      },
      "site": {
        "content": "$2"
      }
    }
  },
  "backupTopbarError": {
    "message": "✕ Backup ($TYPE$) failed: $SITE$",
    "placeholders": {
      "type": {
        "content": "$1"
      },
      "site": {
        "content": "$2"
      }
    }
  },
  "backupStartDb": {
    "message": "Creating database dump (.sql.gz) on server…"
  },
  "backupStartFiles": {
    "message": "Scanning filesystem under wp-content…"
  },
  "backupPhaseDumping": {
    "message": "Exporting & compressing database on server…"
  },
  "backupPhaseScanning": {
    "message": "Collecting file list under wp-content…"
  },
  "backupPhaseArchiving": {
    "message": "Packing ZIP archive: $PROCESSED$ / $TOTAL$ files…",
    "placeholders": {
      "processed": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      }
    }
  },
  "backupPhaseDownloadingPct": {
    "message": "Downloading: $LOADED$ / $TOTAL$ ($PCT$%)…",
    "placeholders": {
      "loaded": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      },
      "pct": {
        "content": "$3"
      }
    }
  },
  "backupPhaseDownloadingBytes": {
    "message": "Downloading: $LOADED$ received…",
    "placeholders": {
      "loaded": {
        "content": "$1"
      }
    }
  },
  "backupPhaseConnecting": {
    "message": "Connecting to server for file download…"
  },
  "backupPhaseDone": {
    "message": "✓ Backup downloaded successfully and cleaned up on server."
  },
  "backupPhaseDoneSize": {
    "message": "✓ Backup downloaded successfully ($SIZE$) and cleaned up on server.",
    "placeholders": {
      "size": {
        "content": "$1"
      }
    }
  },
  "backupPhaseError": {
    "message": "Error: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "backupDbSuccessToast": {
    "message": "Database backup (.sql.gz) completed."
  },
  "backupFilesSuccessToast": {
    "message": "Files backup (.zip) completed."
  },
  "backupFailedToast": {
    "message": "Backup failed: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "fmTitle": {
    "message": "File Manager & Code Editor"
  },
  "fmProTeaserDesc": {
    "message": "Browse WordPress files and edit PHP, JS, CSS, or JSON directly with automatic PHP syntax checks and auto-rollback protection."
  },
  "fmUnlockBtn": {
    "message": "Unlock File Manager"
  },
  "fmOpenBtn": {
    "message": "Open File Manager"
  },
  "fmCloseBtn": {
    "message": "Close File Manager"
  },
  "fmAuthHint": {
    "message": "Enter WP Username & Application Password to browse and edit files."
  },
  "fmNoFileSelected": {
    "message": "Select a file from the left tree…"
  },
  "fmCriticalBadge": {
    "message": "Critical File"
  },
  "fmRollbackBtn": {
    "message": "Rollback"
  },
  "fmSaveBtn": {
    "message": "Save File"
  },
  "fmSavingBtn": {
    "message": "Saving…"
  },
  "fmEditorPlaceholder": {
    "message": "Select an editable file (.php, .js, .css, .json, .html, .log, .htaccess) to view or edit…"
  },
  "fmReadyStatus": {
    "message": "PHP syntax check & auto-rollback active."
  },
  "fmLoadingDir": {
    "message": "Loading directory…"
  },
  "fmEmptyDir": {
    "message": "Directory is empty."
  },
  "fmLoadingFile": {
    "message": "Loading file…"
  },
  "fmCriticalLoadedHint": {
    "message": "Critical file: confirmation required before saving."
  },
  "fmCriticalConfirmDialog": {
    "message": "SECURITY WARNING: \"$FILE$\" is a critical WordPress system file. Incorrect changes can break your entire site. Do you really want to unlock and save changes to this file?",
    "placeholders": {
      "file": {
        "content": "$1",
        "example": "wp-config.php"
      }
    }
  },
  "fmDiscardChangesConfirm": {
    "message": "You have unsaved changes. Discard changes and switch file?"
  },
  "fmSavingStatus": {
    "message": "Checking syntax & saving file…"
  },
  "fmVerifyingPhpStatus": {
    "message": "Verifying WordPress health after PHP save…"
  },
  "fmSavedWithLint": {
    "message": "✓ Saved (PHP syntax verified & backup created)."
  },
  "fmSavedSuccess": {
    "message": "✓ File saved & safety backup created."
  },
  "fmFatalDetectedRollback": {
    "message": "PHP error detected! Triggering automatic rollback…"
  },
  "fmAutoRollbackDone": {
    "message": "Auto-rollback restored previous working version."
  },
  "fmAutoRollbackServerHandled": {
    "message": "Server shutdown handler triggered rollback."
  },
  "fmRollbackConfirm": {
    "message": "Restore previous version of this file?"
  },
  "fmRollbackSuccess": {
    "message": "✓ Previous version restored."
  },
  "notifVulnTitle": {
    "message": "OWPD Security Alert: $SITE$",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifVulnBodySingle": {
    "message": "1 security vulnerability was detected on $SITE$. Click to inspect details.",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifVulnBodyPlural": {
    "message": "$COUNT$ security vulnerabilities were detected on $SITE$. Click to inspect details.",
    "placeholders": {
      "site": {
        "content": "$1"
      },
      "count": {
        "content": "$2"
      }
    }
  },
  "importSuccess": {
    "message": "$COUNT$ installations imported.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "importFailed": {
    "message": "Import failed: $ERROR$",
    "placeholders": {
      "error": {
        "content": "$1"
      }
    }
  },
  "invalidFormat": {
    "message": "Invalid JSON format"
  },
  "navSettings": {
    "message": "Settings"
  },
  "settingsTitle": {
    "message": "Appearance & Settings"
  },
  "settingsThemeMode": {
    "message": "Color Mode"
  },
  "theme_system": {
    "message": "System"
  },
  "theme_light": {
    "message": "Light"
  },
  "theme_dark": {
    "message": "Dark"
  },
  "settingsAccentColor": {
    "message": "Primary Accent Color"
  },
  "accentOrange": {
    "message": "Signal Orange"
  },
  "accentCobalt": {
    "message": "Electric Cobalt"
  },
  "accentEmerald": {
    "message": "Emerald Terminal"
  },
  "accentAmber": {
    "message": "Amber Volt"
  },
  "accentViolet": {
    "message": "Hyper Violet"
  },
  "accentCrimson": {
    "message": "Crimson Pulse"
  },
  "settingsNotifications": {
    "message": "Desktop Notifications"
  },
  "notifyOfflineLabel": {
    "message": "Alert when a site goes offline"
  },
  "notifyOfflineDesc": {
    "message": "Triggers a system notification if a site becomes unreachable or returns an error."
  },
  "notifyUpdatesLabel": {
    "message": "Alert on new available updates"
  },
  "notifyUpdatesDesc": {
    "message": "Shows the number of pending core, plugin, or theme updates."
  },
  "notifOfflineTitle": {
    "message": "OWPD Alert: $SITE$ offline",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifOfflineBody": {
    "message": "$URL$ is currently unreachable or returned an error. Click to inspect.",
    "placeholders": {
      "url": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesTitle": {
    "message": "OWPD Updates: $SITE$",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesBodySingle": {
    "message": "1 new update is available for $SITE$.",
    "placeholders": {
      "site": {
        "content": "$1"
      }
    }
  },
  "notifUpdatesBodyPlural": {
    "message": "$COUNT$ updates are available for $SITE$.",
    "placeholders": {
      "site": {
        "content": "$1"
      },
      "count": {
        "content": "$2"
      }
    }
  },
  "settingsLicenseTitle": {
    "message": "License & Membership"
  },
  "licensePlaceholder": {
    "message": "OWPD-XXXX-XXXX-XXXX-XXXX"
  },
  "licenseActivateBtn": {
    "message": "Activate"
  },
  "licenseRefreshBtn": {
    "message": "↻ Refresh"
  },
  "licenseRemoveBtn": {
    "message": "Remove"
  },
  "licenseFreeTitle": {
    "message": "Plan: OWPD Free (max. 3 sites)"
  },
  "licenseFreeDesc": {
    "message": "Upgrade with a monthly Ko-fi Membership to Pro (6 sites + Backups & Security Audit) or Ultimate (Unlimited sites + all Pro features)."
  },
  "licenseActivePrefix": {
    "message": "● Active: OWPD"
  },
  "licenseLimitLabel": {
    "message": "Site limit"
  },
  "licenseUnlimited": {
    "message": "Unlimited"
  },
  "licenseSitesUnit": {
    "message": "sites"
  },
  "licenseDevicesLabel": {
    "message": "Devices"
  },
  "licenseActiveUntil": {
    "message": "Active until"
  },
  "licenseMonthlySub": {
    "message": "monthly Ko-fi Membership"
  },
  "licenseLifetime": {
    "message": "Unlimited license"
  },
  "licenseUpgradePrompt": {
    "message": "is available starting with OWPD $PLAN$. Activate your license under Settings.",
    "placeholders": {
      "plan": {
        "content": "$1"
      }
    }
  },
  "licenseActivatedToast": {
    "message": "OWPD $PLAN$ activated!",
    "placeholders": {
      "plan": {
        "content": "$1"
      }
    }
  },
  "licenseRefreshedToast": {
    "message": "License status successfully refreshed."
  },
  "licenseRemovedToast": {
    "message": "License removed from this device (Free mode)."
  },
  "licenseLimitReachedToast": {
    "message": "Limit reached ($USED$/$MAX$). Upgrade to OWPD $PLAN$ to add more sites.",
    "placeholders": {
      "used": {
        "content": "$1"
      },
      "max": {
        "content": "$2"
      },
      "plan": {
        "content": "$3"
      }
    }
  },
  "expandSidebar": {
    "message": "Expand sidebar"
  },
  "collapseSidebar": {
    "message": "Collapse sidebar"
  },
  "detailNavMonitor": {
    "message": "Monitor"
  },
  "detailNavData": {
    "message": "Data and Files"
  },
  "detailNavConfig": {
    "message": "Configuration"
  },
  "detailTabOverview": {
    "message": "Overview"
  },
  "detailTabUpdates": {
    "message": "Updates"
  },
  "detailTabSecurity": {
    "message": "Security"
  },
  "detailTabBackups": {
    "message": "Backups"
  },
  "detailTabFiles": {
    "message": "Files"
  },
  "detailTabSettings": {
    "message": "Settings"
  },
  "detailOverviewTitle": {
    "message": "Installation Overview"
  },
  "edit": {
    "message": "Edit"
  },
  "noNotesHint": {
    "message": "No notes saved."
  },
  "backupSectionDesc": {
    "message": "Create an on-demand compressed database dump (.sql.gz) or full wp-content archive (.zip). Temporary files are automatically removed from the server after download."
  },
  "footerLicenseNote": {
    "message": "MIT License (Companion: GPL-2.0+)"
  },
  "footerTerms": {
    "message": "Terms / EULA"
  },
  "footerPrivacy": {
    "message": "Privacy Policy"
  },
  "footerImprint": {
    "message": "Imprint"
  },
  "updCardSubtitle": {
    "message": "Single updates are included in Free · Multi-select & batch updates require OWPD Pro."
  },
  "updBatchEverything": {
    "message": "Run all $COUNT$ updates",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updSectionCore": {
    "message": "WordPress Core"
  },
  "updSectionPlugins": {
    "message": "Plugins"
  },
  "updSectionThemes": {
    "message": "Themes"
  },
  "updSectionTranslations": {
    "message": "Translations"
  },
  "updBatchCore": {
    "message": "Update WordPress"
  },
  "updBatchPluginsAll": {
    "message": "Update all plugins ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchPluginsSelected": {
    "message": "Update selected plugins ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchThemesAll": {
    "message": "Update all themes ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchThemesSelected": {
    "message": "Update selected themes ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updBatchTranslations": {
    "message": "Update translations ($COUNT$)",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updSelectAll": {
    "message": "Select all"
  },
  "updSelectedCount": {
    "message": "$SELECTED$ / $TOTAL$ selected",
    "placeholders": {
      "selected": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      }
    }
  },
  "updActionSingle": {
    "message": "Update"
  },
  "updActionUpdating": {
    "message": "Updating…"
  },
  "updActionDone": {
    "message": "Updated"
  },
  "updTestedWithWp": {
    "message": "Compatible with WP $VER$",
    "placeholders": {
      "ver": {
        "content": "$1"
      }
    }
  },
  "updProFeatureHint": {
    "message": "Multi-select & batch updates require OWPD Pro."
  },
  "updSuccessToast": {
    "message": "✓ $COUNT$ update(s) installed successfully.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updPartialErrorToast": {
    "message": "$OK$ updated, $FAIL$ failed.",
    "placeholders": {
      "ok": {
        "content": "$1"
      },
      "fail": {
        "content": "$2"
      }
    }
  },
  "updCompanionVersionHint": {
    "message": "Please update the OWPD Companion plugin on this site to use remote updates."
  },
  "updRunningGuardMsg": {
    "message": "Remote updates are currently in progress. Leave this page anyway?"
  },
  "updProgressStep": {
    "message": "Updating ($CURRENT$ / $TOTAL$): $ITEM$…",
    "placeholders": {
      "current": {
        "content": "$1"
      },
      "total": {
        "content": "$2"
      },
      "item": {
        "content": "$3"
      }
    }
  },
  "updProgressSyncing": {
    "message": "Updates installed – refreshing site status & security scan…"
  },
  "updProgressDone": {
    "message": "✓ All $COUNT$ update(s) completed successfully.",
    "placeholders": {
      "count": {
        "content": "$1"
      }
    }
  },
  "updProgressPartial": {
    "message": "⚠ $OK$ updated, $ERR$ failed.",
    "placeholders": {
      "ok": {
        "content": "$1"
      },
      "err": {
        "content": "$2"
      }
    }
  },
  "updProgressFailed": {
    "message": "✕ Update failed."
  },
  "updActionQueued": {
    "message": "Queued"
  }
}

```


---
## File: `extension/css/style.css`
```css
/**
 * OWPD - Olpo's WordPressDock
 * Description: Lightweight multi-site dashboard and companion for WordPress.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

/* CARBON: flach, Haarlinien, Monospace für Daten, dynamischer Akzent */
:root {
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;

  --bg-body: #f5f5f4;
  --bg-surface: #ffffff;
  --bg-surface-alt: #fafaf9;
  --bg-hover: #f0f0ee;
  --bg-input: #ffffff;
  --bg-header: rgba(245, 245, 244, 0.85);
  --bg-sidebar: #fafaf9;

  --border-color: #e4e4e1;
  --border-strong: #c9c9c4;

  --text-main: #111113;
  --text-muted: #6b6b73;
  --text-faint: #a1a1aa;

  --primary: #e8501f;
  --primary-hover: #c9400f;
  --on-primary: #ffffff;
  --primary-soft: rgba(232, 80, 31, 0.07);
  --primary-ring: rgba(232, 80, 31, 0.45);

  --success: #138a4b;
  --success-soft: rgba(19, 138, 75, 0.1);
  --warning: #a8670a;
  --warning-soft: rgba(217, 138, 0, 0.12);
  --danger: #d12a2a;
  --danger-soft: rgba(209, 42, 42, 0.09);

  /* Syntax Highlighting (Light) */
  --tok-comment: #8e8e98;
  --tok-keyword: #c43d14;
  --tok-string: #138a4b;
  --tok-number: #b45309;
  --tok-function: #1d4ed8;
  --tok-variable: #7c3aed;
  --tok-property: #0f766e;
  --tok-tag: #be123c;

  --shadow-sm: none;
  --shadow-md: none;
  --shadow-lg: 0 20px 50px rgba(0, 0, 0, 0.25);
  --backdrop: rgba(17, 17, 19, 0.5);

  --logo-1: #1d1d20;
  --logo-2: #0e0e10;
  --logo-line: #f4f4f5;
  --logo-dot: #e8501f;
  --logo-radius: 8px;

  --radius-sm: 0.4rem;
  --radius-md: 0.6rem;
  --radius-lg: 0.8rem;
  --transition: 0.16s ease;
}

[data-theme="dark"] {
  --bg-body: #0a0a0b;
  --bg-surface: #111113;
  --bg-surface-alt: #151518;
  --bg-hover: #1a1a1e;
  --bg-input: #0d0d0f;
  --bg-header: rgba(10, 10, 11, 0.82);
  --bg-sidebar: #0d0d0f;

  --border-color: #232327;
  --border-strong: #3a3a41;

  --text-main: #ededef;
  --text-muted: #8b8b94;
  --text-faint: #55555d;

  --primary: #ff6a3d;
  --primary-hover: #ff8a63;
  --on-primary: #1a0a04;
  --primary-soft: rgba(255, 106, 61, 0.09);
  --primary-ring: rgba(255, 106, 61, 0.5);

  --success: #3ddc97;
  --success-soft: rgba(61, 220, 151, 0.1);
  --warning: #f5b83d;
  --warning-soft: rgba(245, 184, 61, 0.11);
  --danger: #ff5c6c;
  --danger-soft: rgba(255, 92, 108, 0.11);

  /* Syntax Highlighting (Dark) */
  --tok-comment: #686873;
  --tok-keyword: #ff7a52;
  --tok-string: #3ddc97;
  --tok-number: #f5b83d;
  --tok-function: #60a5fa;
  --tok-variable: #c084fc;
  --tok-property: #2dd4bf;
  --tok-tag: #fb7185;

  --shadow-lg: 0 24px 60px rgba(0, 0, 0, 0.7);
  --backdrop: rgba(0, 0, 0, 0.72);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  font-size: 62.5%;
}

body {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 1.3rem;
  line-height: 1.5;
  letter-spacing: -0.005em;
  color: var(--text-main);
  background-color: var(--bg-body);
}

/* --- Carbon SVG Logo --- */
.owpd-logo {
  width: 2.8rem;
  height: 2.8rem;
  flex-shrink: 0;
  display: block;
}

.owpd-logo__line {
  stroke: var(--logo-line);
  stroke-width: 1.6;
  fill: none;
}

.owpd-logo__line--w {
  stroke: var(--logo-line);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
}

.owpd-logo__dot {
  fill: var(--logo-dot);
  transition: fill var(--transition);
}

/* --- Buttons & Inputs --- */
.owpd-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.55rem;
  padding: 0.55rem 1rem;
  font-size: 1.2rem;
  font-weight: 500;
  font-family: inherit;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-main);
  cursor: pointer;
  text-decoration: none;
  transition: background var(--transition), border-color var(--transition), color var(--transition);
}

.owpd-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.owpd-btn:focus-visible {
  outline: 2px solid var(--primary-ring);
  outline-offset: 1px;
}

.owpd-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.owpd-btn--sm {
  padding: 0.4rem 0.85rem;
  font-size: 1.15rem;
}

.owpd-btn--primary {
  background: var(--text-main);
  border-color: var(--text-main);
  color: var(--bg-body);
  font-weight: 600;
  box-shadow: none;
}

.owpd-btn--primary:hover:not(:disabled) {
  background: var(--primary);
  border-color: var(--primary);
  color: var(--on-primary);
}

.owpd-btn--login,
.owpd-btn--success {
  background: var(--success-soft);
  border-color: rgba(19, 138, 75, 0.28);
  color: var(--success);
  font-weight: 600;
}

.owpd-btn--login:hover,
.owpd-btn--success:hover {
  background: var(--success);
  border-color: var(--success);
  color: #ffffff;
}

[data-theme="dark"] .owpd-btn--login:hover,
[data-theme="dark"] .owpd-btn--success:hover {
  color: #051b11;
}

.owpd-btn--danger {
  color: var(--danger);
  border-color: var(--danger-soft);
}

.owpd-btn--danger:hover {
  background: var(--danger-soft);
  border-color: var(--danger);
}

.owpd-input,
.owpd-select,
.owpd-textarea {
  width: 100%;
  padding: 0.7rem 1rem;
  font-size: 1.25rem;
  font-family: inherit;
  color: var(--text-main);
  background: var(--bg-input);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  outline: none;
  transition: border-color var(--transition);
}

.owpd-input:focus,
.owpd-select:focus,
.owpd-textarea:focus {
  box-shadow: none;
  border-color: var(--primary);
}

/* --- Badges (Monospace Data) --- */
.owpd-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: 0.3rem;
  padding: 0.2rem 0.65rem;
  font: 500 1.05rem var(--font-mono);
  letter-spacing: 0.01em;
}

.owpd-badge--online {
  background: var(--success-soft);
  color: var(--success);
}

.owpd-badge--offline,
.owpd-badge--danger,
.owpd-badge--error,
.owpd-badge--auth_error {
  background: var(--danger-soft);
  color: var(--danger);
}

.owpd-badge--updates {
  background: var(--warning-soft);
  color: var(--warning);
}

.owpd-badge--neutral {
  background: transparent;
  color: var(--text-muted);
  border: 1px solid var(--border-color);
}

.owpd-badge--pro-locked {
  background: transparent;
  color: var(--text-muted);
  border: 1px dashed var(--border-strong);
  cursor: pointer;
}

.owpd-badge--pro-locked:hover {
  border-color: var(--primary);
  color: var(--primary);
}

.owpd-dot {
  border-radius: 0.1rem;
  width: 0.55rem;
  height: 0.55rem;
  background: currentColor;
}

.owpd-badge--online .owpd-dot {
  box-shadow: none;
  animation: owpd-blink 2.4s steps(1) infinite;
}

@keyframes owpd-blink {
  50% { opacity: 0.35; }
}

@media (prefers-reduced-motion: reduce) {
  .owpd-badge--online .owpd-dot { animation: none; }
}

/* --- IDENTISCHE SITE-KARTEN (Sidepanel & Dashboard) --- */
.owpd-card,
.sp-card,
.db-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  padding: 1.35rem 1.45rem;
  box-shadow: none;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  transform: none !important;
  transition: border-color var(--transition);
}

.owpd-card:hover,
.sp-card:hover,
.db-card:hover {
  border-color: var(--primary);
}

.owpd-card__top,
.sp-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.owpd-card__identity {
  min-width: 0;
}

.owpd-card__category {
  font: 500 0.95rem var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--primary);
  margin-bottom: 0.2rem;
}

.owpd-card__name,
.sp-card__name {
  font-size: 1.4rem;
  font-weight: 600;
  margin: 0;
  line-height: 1.25;
}

.owpd-card__url,
.sp-card__url {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: 1.15rem;
  color: var(--text-muted);
  text-decoration: none;
  word-break: break-all;
  margin-top: 0.2rem;
}

.owpd-card__url:hover,
.sp-card__url:hover {
  color: var(--primary);
}

.owpd-card__meta,
.sp-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 1rem;
}

.owpd-card__actions,
.sp-card__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
  margin-top: 1.1rem;
  padding-top: 0.95rem;
  border-top: 1px dashed var(--border-color);
}

.owpd-card__details-btn {
  margin-left: auto;
}

/* --- SIDE PANEL LAYOUT --- */
.sp-body {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.sp-header {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  padding: 1.1rem 1.4rem;
  background: var(--bg-header);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border-color);
}

.sp-header__brand-wrap {
  display: flex;
  align-items: center;
  gap: 0.9rem;
}

.sp-header__brand {
  display: flex;
  flex-direction: column;
  font-size: 1.45rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.15;
  margin: 0;
}

.sp-header__tag {
  font: 500 0.95rem var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.sp-header__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.sp-toolbar {
  padding: 1rem 1.4rem;
  background: var(--bg-surface-alt);
  border-bottom: 1px solid var(--border-color);
}

.sp-active-context {
  margin: 1.2rem 1.4rem 0;
  padding: 1.1rem 1.2rem;
  background: transparent;
  border: 1px solid var(--border-color);
  border-left: 0.2rem solid var(--primary);
  border-radius: var(--radius-sm);
}

.sp-active-context__label {
  font: 500 1rem var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--primary);
  margin-bottom: 0.35rem;
}

.sp-active-context__title {
  font-weight: 600;
  font-size: 1.35rem;
  margin-bottom: 0.8rem;
}

.sp-active-context__links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.sp-list {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.2rem 1.4rem 2.4rem;
}

/* --- FULLSCREEN DASHBOARD LAYOUT --- */
.db-layout {
  display: grid;
  grid-template-columns: 25rem 1fr;
  min-height: 100vh;
  transition: grid-template-columns var(--transition);
}

.db-layout.is-sidebar-collapsed {
  grid-template-columns: 6.4rem 1fr;
}

.db-sidebar {
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border-color);
  padding: 2rem 1.6rem;
  display: flex;
  flex-direction: column;
  gap: 2rem;
  min-width: 0;
  transition: padding var(--transition);
}

.db-layout.is-sidebar-collapsed .db-sidebar {
  padding: 1.6rem 1rem;
  align-items: center;
}

.db-brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  width: 100%;
}

.db-layout.is-sidebar-collapsed .db-brand {
  flex-direction: column;
  justify-content: center;
  gap: 0.8rem;
}

.db-brand__left {
  display: flex;
  align-items: center;
  gap: 1rem;
  min-width: 0;
}

.db-brand__controls {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-shrink: 0;
}

.db-layout.is-sidebar-collapsed .db-brand__text,
.db-layout.is-sidebar-collapsed .db-sidebar__collapsible,
.db-layout.is-sidebar-collapsed .db-nav,
.db-layout.is-sidebar-collapsed .db-sidebar__footer {
  display: none !important;
}

.db-sidebar__toggle {
  padding: 0.35rem 0.65rem;
  font-family: var(--font-mono);
  line-height: 1;
}

.db-brand__title {
  font-size: 1.65rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.15;
}

.db-brand__sub {
  font: 500 0.95rem var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.db-nav {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.db-nav__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 1.25rem;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: color var(--transition), background var(--transition);
}

.db-nav__item:hover {
  color: var(--text-main);
  background: var(--bg-hover);
}

.db-nav__item--active,
.db-nav__item--active:hover {
  background: transparent;
  color: var(--text-main);
  font-weight: 600;
  box-shadow: inset 0.2rem 0 0 var(--primary);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}

.db-main {
  padding: 2.4rem 3.2rem;
  max-width: 144rem;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.db-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1.6rem;
  margin-bottom: 2.4rem;
}

.db-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr));
  gap: 1.6rem;
  margin-bottom: 2.4rem;
}

.db-stat-card {
  position: relative;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  padding: 1.5rem 1.8rem;
  box-shadow: none;
}

.db-stat-card::before {
  content: "";
  position: absolute;
  inset: 0 auto auto 0;
  width: 1.2rem;
  height: 1.2rem;
  border-top: 0.2rem solid var(--stat-accent, var(--primary));
  border-left: 0.2rem solid var(--stat-accent, var(--primary));
  border-radius: var(--radius-md) 0 0 0;
}

.db-stat-card:nth-child(2) {
  --stat-accent: var(--success);
}

.db-stat-card:nth-child(3) {
  --stat-accent: var(--warning);
}

.db-stat-card:nth-child(4) {
  --stat-accent: var(--danger);
}

.db-stat-card__label {
  font: 500 1rem var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.db-stat-card__value {
  font: 500 3.2rem var(--font-mono);
  letter-spacing: -0.04em;
  margin-top: 0.4rem;
}

.db-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(33rem, 1fr));
  gap: 1.6rem;
}

/* --- SETTINGS VIEW & THEME/COLOR PICKER --- */
.owpd-settings-panel {
  max-width: 68rem;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  padding: 2.2rem;
  display: flex;
  flex-direction: column;
  gap: 2.2rem;
}

.owpd-settings-section__title {
  font: 600 1.1rem var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
  margin: 0 0 1rem;
}

.owpd-segmented {
  display: inline-flex;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-alt);
  padding: 0.3rem;
  gap: 0.3rem;
}

.owpd-segmented__btn {
  padding: 0.55rem 1.2rem;
  font-size: 1.2rem;
  font-weight: 500;
  font-family: inherit;
  border: 1px solid transparent;
  border-radius: calc(var(--radius-sm) - 1px);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: all var(--transition);
}

.owpd-segmented__btn:hover {
  color: var(--text-main);
}

.owpd-segmented__btn--active {
  background: var(--bg-surface);
  border-color: var(--border-color);
  color: var(--text-main);
  font-weight: 600;
}

.owpd-swatch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr));
  gap: 1rem;
}

.owpd-swatch-btn {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.9rem 1.2rem;
  background: var(--bg-surface-alt);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  color: var(--text-main);
  font-size: 1.25rem;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: border-color var(--transition), background var(--transition);
}

.owpd-swatch-btn:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.owpd-swatch-btn--active {
  border-color: var(--primary);
  background: var(--primary-soft);
  font-weight: 600;
}

.owpd-swatch-btn__dot {
  width: 1.6rem;
  height: 1.6rem;
  border-radius: 50%;
  flex-shrink: 0;
  border: 2px solid rgba(255, 255, 255, 0.25);
}

/* --- FULLSCREEN DETAIL VIEW & SUB-NAVIGATION --- */
.owpd-detail-view:not([hidden]) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: calc(100vh - 4.8rem);
}

.owpd-detail-header {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-bottom: 2rem;
}

.owpd-detail-header__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.owpd-detail-header__title-row {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.owpd-detail-header__title {
  margin: 0;
  font-size: 2.2rem;
  font-weight: 700;
  line-height: 1.2;
}

.owpd-detail-header__badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.owpd-detail-workspace {
  display: grid;
  grid-template-columns: 21rem 1fr;
  gap: 2.4rem;
  flex: 1;
  min-height: 0;
  align-items: stretch;
}

@media (max-width: 900px) {
  .owpd-detail-workspace {
    grid-template-columns: 1fr;
  }
}

.owpd-detail-subnav {
  display: flex;
  flex-direction: column;
  gap: 1.8rem;
  padding-right: 0.6rem;
}

.owpd-detail-subnav__group {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.owpd-detail-subnav__heading {
  font: 500 1rem var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-faint);
  padding: 0 1rem;
  margin-bottom: 0.2rem;
}

.owpd-detail-subnav__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  width: 100%;
  padding: 0.7rem 1rem;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 1.25rem;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: color var(--transition), background var(--transition);
}

.owpd-detail-subnav__item:hover {
  color: var(--text-main);
  background: var(--bg-hover);
}

.owpd-detail-subnav__item.is-active,
.owpd-detail-subnav__item.is-active:hover {
  background: var(--bg-surface);
  color: var(--text-main);
  font-weight: 600;
  box-shadow: inset 0.2rem 0 0 var(--primary);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}

.owpd-detail-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.owpd-detail-tab-panel:not([hidden]) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.owpd-detail-fill {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.owpd-detail-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  padding: 2rem 2.2rem;
}

.owpd-detail-panel {
  width: 100%;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  padding: 2.2rem;
}

.owpd-form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1.4rem;
  flex: 1;
}

.owpd-form-group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.owpd-form-group--full {
  grid-column: 1 / -1;
}

.owpd-form-group label {
  font: 500 1rem var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.owpd-update-list {
  list-style: none;
  padding: 0;
  margin: 0.8rem 0 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.owpd-update-list li {
  display: flex;
  justify-content: space-between;
  padding: 0.7rem 1rem;
  background: var(--bg-surface-alt);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 1.2rem;
}

/* --- SECURITY AUDIT SECTION (Detail View) --- */
.owpd-sec-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: 0.8rem;
  margin-bottom: 1.1rem;
}

.owpd-sec-kpi {
  padding: 0.8rem 1rem;
  background: var(--bg-surface-alt);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
}

.owpd-sec-kpi__label {
  font: 500 0.95rem var(--font-mono);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.owpd-sec-kpi__val {
  font: 600 1.3rem var(--font-mono);
  margin-top: 0.25rem;
  color: var(--text-main);
}

.owpd-vuln-list {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.owpd-vuln-item {
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.owpd-vuln-item[open] {
  border-color: var(--border-strong);
}

.owpd-vuln-item__summary {
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
  padding: 0.85rem 1.1rem;
  cursor: pointer;
  user-select: none;
}

.owpd-vuln-item__summary::-webkit-details-marker {
  display: none;
}

.owpd-vuln-item__summary:hover {
  background: var(--bg-hover);
}

.owpd-vuln-item__left {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
  flex-wrap: wrap;
}

.owpd-vuln-item__title {
  font-weight: 600;
  font-size: 1.25rem;
  color: var(--text-main);
}

.owpd-vuln-item__meta {
  font-family: var(--font-mono);
  font-size: 1.1rem;
  color: var(--text-muted);
  white-space: nowrap;
}

.owpd-vuln-item__body {
  padding: 0.9rem 1.1rem 1.1rem;
  border-top: 1px dashed var(--border-color);
  background: var(--bg-surface-alt);
  font-size: 1.2rem;
  color: var(--text-muted);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.owpd-vuln-item__footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.8rem;
  font-family: var(--font-mono);
  font-size: 1.1rem;
}

.owpd-sev-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.18rem 0.55rem;
  border-radius: 0.25rem;
  font: 600 1rem var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.owpd-sev-pill--critical,
.owpd-sev-pill--high {
  background: var(--danger-soft);
  color: var(--danger);
}

.owpd-sev-pill--medium {
  background: var(--warning-soft);
  color: var(--warning);
}

.owpd-sev-pill--low {
  background: transparent;
  color: var(--text-muted);
  border: 1px solid var(--border-color);
}

.owpd-empty {
  text-align: center;
  padding: 3.2rem 1.6rem;
  color: var(--text-muted);
  background: var(--bg-surface);
  border: 1px dashed var(--border-color);
  border-radius: var(--radius-md);
}

/* --- FILE MANAGER & CODE EDITOR (Detail View - Pro/Ultimate) --- */
.owpd-fm-split {
  display: grid;
  grid-template-columns: 24rem 1fr;
  flex: 1;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  overflow: hidden;
  min-height: 44rem;
}

@media (max-width: 780px) {
  .owpd-fm-split {
    grid-template-columns: 1fr;
  }
}

.owpd-fm-tree {
  border-right: 1px solid var(--border-color);
  background: var(--bg-surface-alt);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.owpd-fm-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  width: 100%;
  padding: 0.65rem 0.9rem;
  border: none;
  border-bottom: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-main);
  font-family: var(--font-mono);
  font-size: 1.15rem;
  text-align: left;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}

.owpd-fm-item:hover:not(:disabled) {
  background: var(--bg-hover);
}

.owpd-fm-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.owpd-fm-item.is-active {
  background: var(--primary-soft);
  color: var(--primary);
  font-weight: 600;
}

.owpd-fm-item--dir {
  font-weight: 600;
}

.owpd-fm-item > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.owpd-fm-item__meta {
  font-size: 1rem;
  color: var(--text-muted);
  flex-shrink: 0;
}

.owpd-fm-editor-pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg-surface);
}

.owpd-fm-editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.8rem;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-surface-alt);
}

.owpd-fm-code-wrap {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 36rem;
  overflow: hidden;
  background: var(--bg-input);
}

.owpd-fm-gutter {
  margin: 0;
  padding: 1rem 0.7rem 2.4rem;
  min-width: 3.8rem;
  text-align: right;
  user-select: none;
  font-family: var(--font-mono);
  font-size: 1.2rem;
  line-height: 1.55;
  font-variant-ligatures: none;
  color: var(--text-faint);
  background: var(--bg-surface-alt);
  border-right: 1px solid var(--border-color);
  overflow: hidden;
}

.owpd-fm-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  background: var(--bg-input);
  overflow: hidden;
}

.owpd-fm-highlight,
.owpd-fm-textarea {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 1rem 1.2rem;
  border: 0;
  outline: none;
  font-family: var(--font-mono);
  font-size: 1.2rem;
  font-weight: 400;
  font-style: normal;
  line-height: 1.55;
  letter-spacing: 0;
  word-spacing: 0;
  font-variant-ligatures: none;
  font-feature-settings: "liga" 0, "calt" 0;
  tab-size: 2;
  -moz-tab-size: 2;
  white-space: pre;
  word-wrap: normal;
  overflow-wrap: normal;
  overflow-x: auto;
  overflow-y: scroll;
  box-sizing: border-box;
}

.owpd-fm-highlight {
  pointer-events: none;
  color: var(--text-main);
  background: transparent;
  z-index: 1;
}

.owpd-fm-highlight code {
  display: block;
  margin: 0;
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  letter-spacing: inherit;
  white-space: inherit;
}

.owpd-fm-textarea {
  z-index: 2;
  resize: none;
  appearance: none;
  -webkit-appearance: none;
  color: transparent;
  -webkit-text-fill-color: transparent;
  caret-color: var(--text-main);
  background: transparent;
}

.owpd-fm-textarea::selection {
  background: var(--primary-soft);
  color: transparent;
  -webkit-text-fill-color: transparent;
}

.owpd-fm-textarea:disabled {
  opacity: 0.65;
  cursor: default;
}

/* Syntax Highlighting Tokens */
.owpd-tok-comment {
  color: var(--tok-comment);
}

.owpd-tok-keyword {
  color: var(--tok-keyword);
}

.owpd-tok-string {
  color: var(--tok-string);
}

.owpd-tok-number {
  color: var(--tok-number);
}

.owpd-tok-function {
  color: var(--tok-function);
}

.owpd-tok-variable {
  color: var(--tok-variable);
}

.owpd-tok-property {
  color: var(--tok-property);
}

.owpd-tok-tag {
  color: var(--tok-tag);
}

/* --- Notification Toggle Rows --- */
.owpd-toggle-list {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.owpd-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1.6rem;
  padding: 1.1rem 1.3rem;
  background: var(--bg-surface-alt);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: border-color var(--transition);
}

.owpd-toggle-row:hover {
  border-color: var(--border-strong);
}

.owpd-toggle-row__title {
  font-size: 1.3rem;
  font-weight: 600;
  color: var(--text-main);
}

.owpd-toggle-row__desc {
  font-size: 1.15rem;
  color: var(--text-muted);
  margin-top: 0.2rem;
}

.owpd-switch {
  appearance: none;
  -webkit-appearance: none;
  width: 3.6rem;
  height: 2rem;
  border-radius: 999px;
  background: var(--border-strong);
  position: relative;
  flex-shrink: 0;
  cursor: pointer;
  transition: background var(--transition);
}

.owpd-switch::after {
  content: "";
  position: absolute;
  top: 0.25rem;
  left: 0.25rem;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 50%;
  background: #ffffff;
  transition: transform var(--transition);
}

.owpd-switch:checked {
  background: var(--primary);
}

.owpd-switch:checked::after {
  transform: translateX(1.6rem);
}

/* ==========================================================================
   Unified Master Card (.sp-card & .db-card)
   ========================================================================== */

.owpd-master-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 1.2rem;
  padding: 1.6rem;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg, 1.2rem);
}

.owpd-master-card__top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
}

.owpd-master-card__name {
  margin: 0;
  font-size: 1.55rem;
  font-weight: 700;
  color: var(--text-main);
  line-height: 1.3;
}

.owpd-master-card__url {
  display: inline-block;
  margin-top: 0.35rem;
  font-family: var(--font-mono);
  font-size: 1.25rem;
  color: var(--text-muted);
  text-decoration: none;
  word-break: break-all;
}

.owpd-master-card__url:hover {
  color: var(--accent, var(--text-main));
  text-decoration: underline;
}

.owpd-master-card__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.owpd-master-card__meta .owpd-badge {
  font-family: var(--font-mono);
}

.owpd-master-card__actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.8rem;
  padding-top: 1.2rem;
  border-top: 1px dashed var(--border-color);
}

/* 1-Click Login Button: Dunkel im Ruhezustand, Akzentfarbe beim Hover */
.owpd-btn--login {
  background-color: #141414;
  border-color: #141414;
  color: #ffffff;
  font-weight: 600;
  transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

[data-theme="dark"] .owpd-btn--login {
  background-color: #0b0b0c;
  border-color: #2c2c30;
  color: #ffffff;
}

.owpd-btn--login:hover:not(:disabled),
.owpd-btn--login:focus-visible:not(:disabled) {
  background-color: var(--accent, #e8501f);
  border-color: var(--accent, #e8501f);
  color: #ffffff;
}

#db-grid .owpd-btn.owpd-btn--login:hover:not(:disabled),
#db-grid .owpd-btn.owpd-btn--login:focus-visible:not(:disabled),
.db-card .owpd-btn.owpd-btn--login:hover:not(:disabled),
.db-card .owpd-btn.owpd-btn--login:focus-visible:not(:disabled),
.sp-card .owpd-btn.owpd-btn--login:hover:not(:disabled),
.sp-card .owpd-btn.owpd-btn--login:focus-visible:not(:disabled),
.owpd-btn.owpd-btn--login:hover:not(:disabled),
.owpd-btn.owpd-btn--login:focus-visible:not(:disabled) {
  background-color: var(--accent, var(--primary, var(--owpd-accent, #e8501f))) !important;
  border-color: var(--accent, var(--primary, var(--owpd-accent, #e8501f))) !important;
  color: #ffffff !important;
}

[data-accent="carbon-orange"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #e8501f !important;
  border-color: #e8501f !important;
}

[data-accent="electric-cobalt"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #2563eb !important;
  border-color: #2563eb !important;
}

[data-accent="emerald-mint"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #059669 !important;
  border-color: #059669 !important;
}

[data-accent="amber-volt"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #d97706 !important;
  border-color: #d97706 !important;
}

[data-accent="cyber-violet"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #7c3aed !important;
  border-color: #7c3aed !important;
}

[data-accent="crimson-rose"] .owpd-btn.owpd-btn--login:hover:not(:disabled) {
  background-color: #e11d48 !important;
  border-color: #e11d48 !important;
}
/* ==========================================================================
   REMOTE UPDATES SECTION (update-core.php Gruppen-Layout + Icons)
   ========================================================================== */

.owpd-upd-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 1.2rem;
  padding-bottom: 1.4rem;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 1.8rem;
}

.owpd-upd-section {
  margin-bottom: 2.2rem;
}

.owpd-upd-section:last-child {
  margin-bottom: 0;
}

.owpd-upd-section__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.8rem;
  margin-bottom: 0.8rem;
}

.owpd-upd-section__title {
  margin: 0;
  font-size: 1.45rem;
  font-weight: 700;
  color: var(--text-main);
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
}

.owpd-upd-table {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-surface-alt);
}

.owpd-upd-selectbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.65rem 1.1rem;
  background: var(--bg-surface);
  font-size: 1.2rem;
  color: var(--text-muted);
}

.owpd-upd-selectbar--top {
  border-bottom: 1px solid var(--border-color);
}

.owpd-upd-selectbar--bottom {
  border-top: 1px solid var(--border-color);
}

.owpd-upd-check-label {
  display: inline-flex;
  align-items: center;
  gap: 0.7rem;
  cursor: pointer;
  user-select: none;
  font-weight: 500;
}

.owpd-upd-check {
  width: 1.5rem;
  height: 1.5rem;
  accent-color: var(--primary);
  cursor: pointer;
  margin: 0;
  flex-shrink: 0;
}

.owpd-upd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1.2rem;
  padding: 1rem 1.1rem;
  border-bottom: 1px solid var(--border-color);
  transition: background var(--transition);
}

.owpd-upd-row:last-child {
  border-bottom: none;
}

.owpd-upd-row:hover {
  background: var(--bg-hover);
}

.owpd-upd-row.is-updating {
  background: var(--primary-soft);
}

.owpd-upd-row.is-error {
  background: var(--danger-soft, rgba(239, 68, 68, 0.1));
}

.owpd-upd-row__left {
  display: flex;
  align-items: center;
  gap: 1.1rem;
  min-width: 0;
  flex: 1;
}

.owpd-plugin-icon {
  width: 3.6rem;
  height: 3.6rem;
  border-radius: 0.55rem;
  border: 1px solid var(--border-color);
  background: var(--bg-surface);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: var(--text-faint);
}

.owpd-plugin-icon img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.owpd-upd-row__info {
  min-width: 0;
  flex: 1;
}

.owpd-upd-row__name {
  font-weight: 600;
  font-size: 1.35rem;
  color: var(--text-main);
  margin-bottom: 0.2rem;
  word-break: break-word;
}

.owpd-upd-row__meta {
  font-family: var(--font-mono);
  font-size: 1.15rem;
  color: var(--text-muted);
  line-height: 1.4;
}

.owpd-upd-row__error {
  margin-top: 0.35rem;
  font-family: var(--font-mono);
  font-size: 1.1rem;
  color: var(--danger);
  word-break: break-word;
}

.owpd-upd-row__right {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  flex-shrink: 0;
}

@media (max-width: 640px) {
  .owpd-upd-row {
    flex-wrap: wrap;
  }
  .owpd-upd-row__right {
    width: 100%;
    justify-content: flex-end;
    padding-top: 0.4rem;
  }
}
/* Remote Updates Live Progress Bar & Queue Pills */
.owpd-upd-progress {
  margin-bottom: 1.8rem;
  padding: 1.2rem 1.4rem;
  background: var(--bg-surface-alt);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
}

.owpd-upd-progress__track {
  height: 0.6rem;
  width: 100%;
  background: var(--border-color);
  border-radius: 999px;
  overflow: hidden;
}

.owpd-upd-progress__bar {
  height: 100%;
  width: 0%;
  background: var(--accent, #e8501f);
  transition: width 0.3s ease, background-color 0.25s ease;
}

.owpd-upd-progress__meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  margin-top: 0.7rem;
  font-family: var(--font-mono);
  font-size: 1.2rem;
}

.owpd-upd-progress__label {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.owpd-upd-progress__pct {
  font-weight: 600;
  flex-shrink: 0;
}

.owpd-upd-pulse {
  display: inline-block;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 50%;
  background: var(--accent, #e8501f);
  flex-shrink: 0;
  animation: owpdPulse 1.1s infinite ease-in-out;
}

@keyframes owpdPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.8); }
}

.owpd-upd-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.85rem;
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 1.15rem;
  border: 1px solid var(--border-color);
}

.owpd-upd-status-pill--running {
  color: var(--accent, #e8501f);
  border-color: color-mix(in srgb, var(--accent, #e8501f) 45%, transparent);
  background: color-mix(in srgb, var(--accent, #e8501f) 10%, transparent);
}

.owpd-upd-status-pill--queued {
  color: var(--text-muted);
  background: var(--bg-surface-alt);
}

.owpd-upd-status-pill--done {
  color: var(--success, #16a34a);
  border-color: color-mix(in srgb, var(--success, #16a34a) 40%, transparent);
  background: color-mix(in srgb, var(--success, #16a34a) 10%, transparent);
}

.owpd-upd-row.is-done {
  background: color-mix(in srgb, var(--success, #16a34a) 6%, transparent);
}

```


---
## File: `extension/js/background.js`
```js
/**
 * OWPD Background Service Worker
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

importScripts('/js/license.js', '/js/security.js');

const BADGE_STYLE = 'dot';
const CHECK_CONCURRENCY = 4;

const ACCENT_BADGE_COLORS = {
  'carbon-orange': '#e8501f',
  'electric-cobalt': '#2563eb',
  'emerald-mint': '#059669',
  'amber-volt': '#d97706',
  'cyber-violet': '#7c3aed',
  'crimson-rose': '#e11d48',
};

const notificationSiteMap = new Map();
let activeCheckAllPromise = null;

function msg(key, substitutions = []) {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('OWPD SidePanel Error:', err));

async function ensureAlarms() {
  const autoCheck = await chrome.alarms.get('owpdAutoCheck');
  if (!autoCheck) {
    chrome.alarms.create('owpdAutoCheck', { periodInMinutes: 60 });
  }

  const licenseCheck = await chrome.alarms.get('owpdLicenseRevalidate');
  if (!licenseCheck) {
    chrome.alarms.create('owpdLicenseRevalidate', { periodInMinutes: 720 });
  }
}

async function initBackground() {
  await ensureAlarms();
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }
  await checkAllStoredSites();
}

chrome.runtime.onInstalled.addListener(() => {
  initBackground();
});

chrome.runtime.onStartup.addListener(() => {
  initBackground();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'owpdAutoCheck') {
    await checkAllStoredSites();
  }
  if (alarm.name === 'owpdLicenseRevalidate' && self.OWPDLicense) {
    await self.OWPDLicense.init({ autoRevalidate: true });
  }
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  const siteId = notificationSiteMap.get(notificationId) || null;
  await openOrFocusDashboard(siteId);
  chrome.notifications.clear(notificationId);
  notificationSiteMap.delete(notificationId);
});

chrome.notifications.onClosed.addListener((notificationId) => {
  notificationSiteMap.delete(notificationId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.sites || changes.accentColor)) {
    chrome.storage.local.get(['sites', 'accentColor']).then(({ sites = [], accentColor }) => {
      updateExtensionBadge(sites, accentColor);
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'CHECK_ALL_SITES') {
    checkAllStoredSites().then((sites) => sendResponse({ ok: true, sites }));
    return true;
  }

  if (message.type === 'CHECK_SINGLE_SITE') {
    checkSingleSiteById(message.siteId).then((site) => sendResponse({ ok: true, site }));
    return true;
  }

  if (message.type === 'SCAN_SITE_SECURITY') {
    scanSingleSiteSecurityById(message.siteId, Boolean(message.forceRefresh))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'OPEN_DASHBOARD') {
    openOrFocusDashboard(message.siteId || null).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'ONE_CLICK_LOGIN') {
    executeOneClickLogin(message.siteId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'SEND_TEST_NOTIFICATION') {
    const notifId = `owpd-test-${Date.now()}`;
    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifTestTitle'),
      message: msg('notifTestBody'),
      priority: 1,
    });
    sendResponse({ ok: true });
    return true;
  }
});

function hasProAccess() {
  return Boolean(self.OWPDLicense && typeof self.OWPDLicense.hasPro === 'function' && self.OWPDLicense.hasPro());
}

function compactSecurityResult(sec) {
  if (!sec || typeof sec !== 'object') return sec;
  return {
    ...sec,
    items: Array.isArray(sec.items)
      ? sec.items.map((item) => ({
          ...item,
          description: item.description ? String(item.description).slice(0, 320) : '',
        }))
      : [],
  };
}

/**
 * Mergt frische Status-Felder pro Site-ID auf den aktuellen Storage-Stand,
 * damit parallele Bearbeitungen durch den Nutzer nicht überschrieben werden.
 */
async function mergeSiteStatusesIntoStorage(statusMap) {
  const { sites: latestSites = [] } = await chrome.storage.local.get('sites');
  const merged = latestSites.map((current) => {
    const patch = statusMap.get(current.id);
    if (!patch) return current;
    return {
      ...current,
      ...patch,
      name: current.name,
      category: current.category,
      url: current.url,
      username: current.username,
      appPassword: current.appPassword,
      notes: current.notes,
    };
  });

  await chrome.storage.local.set({ sites: merged });
  return merged;
}

/**
 * 1-Click Admin Login (mit strikter Origin-Validierung der zurückgegebenen login_url)
 */
async function executeOneClickLogin(siteId) {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const site = sites.find((s) => s.id === siteId);
  if (!site || !site.username || !site.appPassword) {
    return { ok: false, error: 'Missing credentials' };
  }

  const cleanUrl = site.url.replace(/\/$/, '');
  const expectedOrigin = new URL(cleanUrl).origin;
  const token = btoa(`${site.username}:${site.appPassword}`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  let res;
  try {
    res = await fetch(`${cleanUrl}/wp-json/owpd/v1/login-token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${token}`,
        'X-OWPD-Authorization': `Basic ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!data.login_url) {
    throw new Error('No login URL returned');
  }

  let parsedLoginUrl;
  try {
    parsedLoginUrl = new URL(String(data.login_url));
  } catch (_) {
    throw new Error('Invalid login URL returned');
  }

  if (
    (parsedLoginUrl.protocol !== 'https:' && parsedLoginUrl.protocol !== 'http:') ||
    parsedLoginUrl.origin !== expectedOrigin
  ) {
    throw new Error('Login URL origin mismatch');
  }

  await chrome.tabs.create({ url: parsedLoginUrl.href });
  return { ok: true };
}

async function openOrFocusDashboard(siteId) {
  const baseUrl = chrome.runtime.getURL('views/dashboard.html');
  const targetUrl = siteId ? `${baseUrl}#site=${encodeURIComponent(siteId)}` : baseUrl;

  const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existingTabs.length > 0) {
    const tab = existingTabs[0];
    await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: targetUrl });
  }
}

function getSiteUpdateCount(site) {
  return (
    (site.pluginsCount || 0) +
    (site.themesCount || 0) +
    (site.translationsCount || 0) +
    (site.coreUpdate ? 1 : 0)
  );
}

function isSiteOfflineOrError(site) {
  return site.status === 'offline' || site.status === 'error' || site.status === 'auth_error';
}

async function evaluateSiteNotifications(previousSite, updatedSite, prefs) {
  const { notifyOffline = true, notifyUpdates = true } = prefs;

  if (notifyOffline && isSiteOfflineOrError(updatedSite) && !isSiteOfflineOrError(previousSite)) {
    const notifId = `owpd-offline-${updatedSite.id}-${Date.now()}`;
    notificationSiteMap.set(notifId, updatedSite.id);

    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifOfflineTitle', [updatedSite.name]),
      message: msg('notifOfflineBody', [updatedSite.url]),
      priority: 2,
    });
  }

  const prevUpdates = getSiteUpdateCount(previousSite);
  const nextUpdates = getSiteUpdateCount(updatedSite);

  if (notifyUpdates && nextUpdates > 0 && nextUpdates > prevUpdates) {
    const notifId = `owpd-updates-${updatedSite.id}-${Date.now()}`;
    notificationSiteMap.set(notifId, updatedSite.id);

    const bodyText =
      nextUpdates === 1
        ? msg('notifUpdatesBodySingle', [updatedSite.name])
        : msg('notifUpdatesBodyPlural', [updatedSite.name, String(nextUpdates)]);

    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifUpdatesTitle', [updatedSite.name]),
      message: bodyText,
      priority: 1,
    });
  }

  if (hasProAccess() && updatedSite.security && updatedSite.security.counts) {
    const prevVulns = previousSite.security?.counts?.total || 0;
    const nextVulns = updatedSite.security.counts.total || 0;

    if (nextVulns > 0 && nextVulns > prevVulns) {
      const notifId = `owpd-vuln-${updatedSite.id}-${Date.now()}`;
      notificationSiteMap.set(notifId, updatedSite.id);

      const bodyText =
        nextVulns === 1
          ? msg('notifVulnBodySingle', [updatedSite.name])
          : msg('notifVulnBodyPlural', [updatedSite.name, String(nextVulns)]);

      chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title: msg('notifVulnTitle', [updatedSite.name]),
        message: bodyText,
        priority: 2,
      });
    }
  }
}

async function fetchSiteStatusPatch(site) {
  const cleanUrl = site.url.replace(/\/$/, '');
  const hasAuth = Boolean(site.username && site.appPassword);
  const endpoint = hasAuth ? `${cleanUrl}/wp-json/owpd/v1/status` : `${cleanUrl}/wp-json/`;

  const headers = { Accept: 'application/json' };
  if (hasAuth) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    headers.Authorization = `Basic ${token}`;
    headers['X-OWPD-Authorization'] = `Basic ${token}`;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let response;
    try {
      response = await fetch(endpoint, { headers, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      return {
        status: response.status === 401 || response.status === 403 ? 'auth_error' : 'error',
        httpCode: response.status,
        lastChecked: Date.now(),
      };
    }

    const data = await response.json();

    if (hasAuth) {
      const scanContext = {
        ...site,
        status: 'online',
        httpCode: 200,
        companionActive: true,
        wpVersion: data.wp_version || '',
        phpVersion: data.php_version || '',
        installedPlugins: Array.isArray(data.installed_plugins) ? data.installed_plugins : [],
        installedThemes: Array.isArray(data.installed_themes) ? data.installed_themes : [],
      };

      const statusPatch = {
        status: 'online',
        httpCode: 200,
        companionActive: true,
        wpVersion: data.wp_version || '',
        phpVersion: data.php_version || '',
        coreUpdate: Boolean(data.core_update),
        newWpVersion: data.new_wp_version || '',
        pluginsCount: Number(data.plugins_count || 0),
        pluginsUpdates: Array.isArray(data.plugins_updates) ? data.plugins_updates : [],
        themesCount: Number(data.themes_count || 0),
        themesUpdates: Array.isArray(data.themes_updates) ? data.themes_updates : [],
        translationsCount: Number(data.translations_count || 0),
        translationsUpdates: Array.isArray(data.translations_updates) ? data.translations_updates : [],
        bricksActive: Boolean(data.bricks_active),
        bricksVersion: data.bricks_version || '',
        lastChecked: Date.now(),
      };

      if (hasProAccess() && self.OWPDSecurity) {
        const securityResult = await self.OWPDSecurity.scanSite(scanContext, { forceRefresh: false });
        if (securityResult) {
          statusPatch.security = compactSecurityResult(securityResult);
        }
      }

      return statusPatch;
    }

    return {
      status: 'online',
      httpCode: 200,
      companionActive: false,
      lastChecked: Date.now(),
    };
  } catch (err) {
    return {
      status: 'offline',
      httpCode: 0,
      lastChecked: Date.now(),
    };
  }
}

async function scanSingleSiteSecurityById(siteId, forceRefresh = true) {
  try {
    if (self.OWPDLicense) {
      await self.OWPDLicense.init();
    }
    if (!hasProAccess()) {
      return { ok: false, error: 'PRO_REQUIRED' };
    }

    const { sites = [], accentColor } = await chrome.storage.local.get(['sites', 'accentColor']);
    const targetSite = sites.find((s) => s.id === siteId);
    if (!targetSite) return { ok: false, error: 'SITE_NOT_FOUND' };
    if (!targetSite.companionActive) return { ok: false, error: 'COMPANION_REQUIRED' };
    if (!targetSite.username || !targetSite.appPassword) {
      return { ok: false, error: 'MISSING_CREDENTIALS' };
    }

    const cleanUrl = targetSite.url.replace(/\/$/, '');
    const token = btoa(`${targetSite.username}:${targetSite.appPassword}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let statusRes;
    try {
      statusRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/status`, {
        headers: {
          Authorization: `Basic ${token}`,
          'X-OWPD-Authorization': `Basic ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!statusRes.ok) {
      return { ok: false, error: `HTTP_${statusRes.status}` };
    }

    const statusData = await statusRes.json();
    const scanTarget = {
      ...targetSite,
      wpVersion: statusData.wp_version || targetSite.wpVersion || '',
      installedPlugins: Array.isArray(statusData.installed_plugins) ? statusData.installed_plugins : [],
      installedThemes: Array.isArray(statusData.installed_themes) ? statusData.installed_themes : [],
    };

    const securityResult = await self.OWPDSecurity.scanSite(scanTarget, { forceRefresh });
    const compacted = compactSecurityResult(securityResult);

    const statusMap = new Map([[siteId, { security: compacted }]]);
    const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
    const updatedSite = mergedSites.find((s) => s.id === siteId) || { ...targetSite, security: compacted };

    await updateExtensionBadge(mergedSites, accentColor);
    return { ok: true, site: updatedSite };
  } catch (err) {
    const errCode = err?.name === 'AbortError' ? 'TIMEOUT' : err?.message || 'SCAN_FAILED';
    return { ok: false, error: errCode };
  }
}

async function checkSingleSiteById(siteId) {
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }

  const {
    sites = [],
    accentColor,
    notifyOffline = true,
    notifyUpdates = true,
  } = await chrome.storage.local.get(['sites', 'accentColor', 'notifyOffline', 'notifyUpdates']);

  const previousSite = sites.find((s) => s.id === siteId);
  if (!previousSite) return null;

  const statusPatch = await fetchSiteStatusPatch(previousSite);
  const previewUpdated = { ...previousSite, ...statusPatch };

  const statusMap = new Map([[siteId, statusPatch]]);
  const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
  const finalSite = mergedSites.find((s) => s.id === siteId) || previewUpdated;

  await evaluateSiteNotifications(previousSite, finalSite, { notifyOffline, notifyUpdates });
  await updateExtensionBadge(mergedSites, accentColor);
  return finalSite;
}

async function checkAllStoredSites() {
  if (activeCheckAllPromise) {
    return activeCheckAllPromise;
  }

  activeCheckAllPromise = (async () => {
    try {
      if (self.OWPDLicense) {
        await self.OWPDLicense.init();
      }

      const {
        sites = [],
        accentColor,
        notifyOffline = true,
        notifyUpdates = true,
      } = await chrome.storage.local.get(['sites', 'accentColor', 'notifyOffline', 'notifyUpdates']);

      if (sites.length === 0) {
        await updateExtensionBadge([], accentColor);
        return [];
      }

      const statusMap = new Map();
      let cursor = 0;

      const worker = async () => {
        while (cursor < sites.length) {
          const currentIndex = cursor++;
          const previousSite = { ...sites[currentIndex] };
          const patch = await fetchSiteStatusPatch(previousSite);
          statusMap.set(previousSite.id, patch);

          const previewUpdated = { ...previousSite, ...patch };
          await evaluateSiteNotifications(previousSite, previewUpdated, { notifyOffline, notifyUpdates });
        }
      };

      const workerCount = Math.min(CHECK_CONCURRENCY, sites.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
      await updateExtensionBadge(mergedSites, accentColor);
      return mergedSites;
    } finally {
      activeCheckAllPromise = null;
    }
  })();

  return activeCheckAllPromise;
}

async function updateExtensionBadge(sites, accentColor = 'carbon-orange') {
  let totalUpdates = 0;
  let offlineCount = 0;
  let criticalOrHighVulns = 0;

  for (const s of sites) {
    if (isSiteOfflineOrError(s)) {
      offlineCount++;
    }
    totalUpdates += getSiteUpdateCount(s);
    if (s.security && s.security.counts) {
      criticalOrHighVulns += (s.security.counts.critical || 0) + (s.security.counts.high || 0);
    }
  }

  if (offlineCount > 0 || criticalOrHighVulns > 0) {
    await chrome.action.setBadgeText({ text: BADGE_STYLE === 'dot' ? '•' : '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#d12a2a' });
    await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    return;
  }

  if (totalUpdates > 0) {
    const badgeColor = ACCENT_BADGE_COLORS[accentColor] || ACCENT_BADGE_COLORS['carbon-orange'];
    await chrome.action.setBadgeText({
      text: BADGE_STYLE === 'dot' ? '•' : String(totalUpdates),
    });
    await chrome.action.setBadgeBackgroundColor({ color: badgeColor });
    await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    return;
  }

  await chrome.action.setBadgeText({ text: '' });
}

```


---
## File: `extension/js/backup.js`
```js
/**
 * OWPD Backup Module (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */
(function (global) {
  'use strict';

  const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB pro HTTP Range Request
  const MAX_CHUNK_RETRIES = 3;

  const activeJobs = new Map();
  const listeners = new Set();
  let unloadGuardAttached = false;

  function handleBeforeUnload(e) {
    if (OWPDBackup.hasActiveJobs()) {
      e.preventDefault();
      e.returnValue = '';
      return '';
    }
  }

  function syncUnloadGuard() {
    const running = OWPDBackup.hasActiveJobs();
    if (running && !unloadGuardAttached) {
      window.addEventListener('beforeunload', handleBeforeUnload);
      unloadGuardAttached = true;
    } else if (!running && unloadGuardAttached) {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unloadGuardAttached = false;
    }
  }

  function notifyListeners(job) {
    syncUnloadGuard();
    const snapshot = OWPDBackup.getActiveJobs();
    listeners.forEach((fn) => {
      try {
        fn(job ? { ...job } : null, snapshot);
      } catch (err) {
        console.error('[OWPDBackup] Listener error:', err);
      }
    });
  }

  function upsertJob(site, type, patch) {
    const existing = activeJobs.get(site.id) || {
      siteId: site.id,
      siteName: site.name || site.url || site.id,
      type,
      status: 'running', // 'running' | 'done' | 'error'
      phase: 'starting',
      percent: 0,
      processed: 0,
      total: 0,
      loadedBytes: 0,
      totalBytes: 0,
      file: '',
      error: '',
      updatedAt: Date.now()
    };

    const updated = {
      ...existing,
      ...patch,
      siteId: site.id,
      siteName: site.name || existing.siteName,
      type: type || existing.type,
      updatedAt: Date.now()
    };

    activeJobs.set(site.id, updated);
    notifyListeners(updated);
    return updated;
  }

  function scheduleJobRemoval(siteId, delayMs = 6000) {
    setTimeout(() => {
      const current = activeJobs.get(siteId);
      if (current && current.status !== 'running') {
        activeJobs.delete(siteId);
        notifyListeners(null);
      }
    }, delayMs);
  }

  function buildAuthHeaders(site, isJson = true) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    const headers = {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`
    };
    if (isJson) {
      headers.Accept = 'application/json';
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  async function parseJsonResponse(res, contextLabel) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (_) {
      const snippet = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      throw new Error(`${contextLabel} (HTTP ${res.status}): Server lieferte kein JSON${snippet ? ` – ${snippet}` : ''}`);
    }
  }

  function triggerBrowserDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchRangeChunkWithRetry(dlUrl, baseHeaders, start, end) {
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
      try {
        const res = await fetch(dlUrl, {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Range: `bytes=${start}-${end}`
          },
          cache: 'no-store'
        });

        if (!res.ok && res.status !== 206) {
          let detail = '';
          try {
            const errJson = await res.json();
            if (errJson && errJson.message) detail = ` – ${errJson.message}`;
          } catch (_) {
            // ignorieren
          }
          throw new Error(`Download failed (HTTP ${res.status}${detail})`);
        }

        const buf = await res.arrayBuffer();
        return {
          buffer: buf,
          contentType: res.headers.get('Content-Type') || 'application/octet-stream'
        };
      } catch (err) {
        lastError = err;
        if (attempt < MAX_CHUNK_RETRIES) {
          await sleep(600 * attempt);
        }
      }
    }
    throw lastError || new Error('Chunk download failed');
  }

  async function cleanupRemoteBackup(site, filename) {
    try {
      const cleanUrl = site.url.replace(/\/$/, '');
      await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/cleanup`, {
        method: 'POST',
        headers: buildAuthHeaders(site, true),
        body: JSON.stringify({ file: filename })
      });
    } catch (_) {
      // Fallback: Server löscht Datei spätestens nach 30 Min. per GC
    }
  }

  async function downloadBackupFile(site, type, filename, expectedSize, onProgress) {
    const totalBytes = Number(expectedSize) || 0;

    const emitProgress = (payload) => {
      upsertJob(site, type, { status: 'running', ...payload });
      if (typeof onProgress === 'function') {
        onProgress(payload);
      }
    };

    emitProgress({
      phase: 'downloading',
      percent: 90,
      loadedBytes: 0,
      totalBytes,
      file: filename
    });

    const cleanUrl = site.url.replace(/\/$/, '');
    const dlUrl = `${cleanUrl}/wp-json/owpd/v1/backup/download?file=${encodeURIComponent(filename)}`;
    const baseHeaders = buildAuthHeaders(site, false);

    if (totalBytes > 0) {
      const parts = [];
      let offset = 0;
      let mimeType = filename.endsWith('.zip') ? 'application/zip' : 'application/gzip';

      while (offset < totalBytes) {
        const end = Math.min(offset + DOWNLOAD_CHUNK_BYTES - 1, totalBytes - 1);
        const { buffer, contentType } = await fetchRangeChunkWithRetry(dlUrl, baseHeaders, offset, end);
        parts.push(buffer);
        if (contentType) mimeType = contentType;

        offset += buffer.byteLength;

        const dlRatio = Math.min(1, offset / totalBytes);
        const overallPct = Math.min(99, Math.round(90 + dlRatio * 9));
        emitProgress({
          phase: 'downloading',
          percent: overallPct,
          loadedBytes: offset,
          totalBytes,
          file: filename
        });

        if (buffer.byteLength === 0) {
          break;
        }
      }

      const blob = new Blob(parts, { type: mimeType });
      triggerBrowserDownload(blob, filename);
      await cleanupRemoteBackup(site, filename);

      const donePayload = {
        phase: 'done',
        percent: 100,
        loadedBytes: blob.size,
        totalBytes: blob.size,
        file: filename
      };
      upsertJob(site, type, { status: 'done', ...donePayload });
      if (typeof onProgress === 'function') {
        onProgress(donePayload);
      }
      scheduleJobRemoval(site.id, 6000);
      return;
    }

    // Fallback falls totalBytes unbekannt (0)
    const res = await fetch(dlUrl, {
      method: 'GET',
      headers: baseHeaders,
      cache: 'no-store'
    });

    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status})`);
    }

    const blob = await res.blob();
    triggerBrowserDownload(blob, filename);
    await cleanupRemoteBackup(site, filename);

    const donePayload = {
      phase: 'done',
      percent: 100,
      loadedBytes: blob.size,
      totalBytes: blob.size,
      file: filename
    };
    upsertJob(site, type, { status: 'done', ...donePayload });
    if (typeof onProgress === 'function') {
      onProgress(donePayload);
    }
    scheduleJobRemoval(site.id, 6000);
  }

  const OWPDBackup = {
    activeJobs,

    getJob(siteId) {
      if (!siteId) return null;
      const job = activeJobs.get(siteId);
      return job ? { ...job } : null;
    },

    getActiveJobs() {
      return Array.from(activeJobs.values()).map((j) => ({ ...j }));
    },

    hasActiveJobs() {
      for (const job of activeJobs.values()) {
        if (job.status === 'running') return true;
      }
      return false;
    },

    isSiteRunning(siteId) {
      const job = activeJobs.get(siteId);
      return Boolean(job && job.status === 'running');
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * Erstellt ein Database-Backup (.sql.gz) und lädt es herunter.
     */
    async runDatabaseBackup(site, onProgress) {
      if (!global.OWPDLicense || !global.OWPDLicense.hasPro()) {
        throw new Error('PRO_REQUIRED');
      }
      if (!site || !site.username || !site.appPassword) {
        throw new Error('MISSING_CREDENTIALS');
      }
      if (this.isSiteRunning(site.id)) {
        throw new Error('BACKUP_ALREADY_RUNNING');
      }

      const emit = (payload) => {
        upsertJob(site, 'db', { status: 'running', ...payload });
        if (typeof onProgress === 'function') onProgress(payload);
      };

      try {
        emit({ phase: 'dumping', percent: 35, error: '' });

        const cleanUrl = site.url.replace(/\/$/, '');
        const res = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/db`, {
          method: 'POST',
          headers: buildAuthHeaders(site, true)
        });

        const data = await parseJsonResponse(res, 'DB Backup failed');
        if (!res.ok || !data.ok || !data.file) {
          throw new Error(data.message || `DB Backup failed (HTTP ${res.status})`);
        }

        await downloadBackupFile(site, 'db', data.file, data.size || 0, onProgress);
        return data;
      } catch (err) {
        upsertJob(site, 'db', {
          status: 'error',
          phase: 'error',
          error: err.message || 'Unknown error'
        });
        scheduleJobRemoval(site.id, 8000);
        throw err;
      }
    },

    /**
     * Erstellt ein Chunked-Files-Backup (.zip) von wp-content + wp-config.php.
     */
    async runFilesBackup(site, onProgress) {
      if (!global.OWPDLicense || !global.OWPDLicense.hasPro()) {
        throw new Error('PRO_REQUIRED');
      }
      if (!site || !site.username || !site.appPassword) {
        throw new Error('MISSING_CREDENTIALS');
      }
      if (this.isSiteRunning(site.id)) {
        throw new Error('BACKUP_ALREADY_RUNNING');
      }

      const emit = (payload) => {
        upsertJob(site, 'files', { status: 'running', ...payload });
        if (typeof onProgress === 'function') onProgress(payload);
      };

      try {
        const cleanUrl = site.url.replace(/\/$/, '');
        const headers = buildAuthHeaders(site, true);

        emit({ phase: 'scanning', percent: 5, error: '' });

        // Schritt 1: Dateiliste inventarisieren
        const initRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/init`, {
          method: 'POST',
          headers
        });
        const initData = await parseJsonResponse(initRes, 'Files init failed');
        if (!initRes.ok || !initData.ok || !initData.jobId) {
          throw new Error(initData.message || `Files init failed (HTTP ${initRes.status})`);
        }

        const jobId = initData.jobId;
        const total = Math.max(1, initData.total || 1);

        emit({ phase: 'archiving', percent: 10, processed: 0, total });

        // Schritt 2: In performanten Batches zippen
        let done = false;
        let finalFile = null;
        let finalSize = 0;

        while (!done) {
          const stepRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/step`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ jobId })
          });
          const stepData = await parseJsonResponse(stepRes, 'Files step failed');
          if (!stepRes.ok || !stepData.ok) {
            throw new Error(stepData.message || `Files step failed (HTTP ${stepRes.status})`);
          }

          const processed = stepData.processed || 0;
          const pct = Math.min(89, Math.max(10, Math.round((processed / total) * 80) + 9));

          emit({
            phase: 'archiving',
            percent: pct,
            processed,
            total
          });

          if (stepData.done) {
            done = true;
            finalFile = stepData.file;
            finalSize = stepData.size || 0;
          }
        }

        // Schritt 3: Resumable 4-MB-Range-Download mit Retry & Cleanup auf Server
        await downloadBackupFile(site, 'files', finalFile, finalSize, onProgress);
        return { file: finalFile, size: finalSize, total };
      } catch (err) {
        upsertJob(site, 'files', {
          status: 'error',
          phase: 'error',
          error: err.message || 'Unknown error'
        });
        scheduleJobRemoval(site.id, 8000);
        throw err;
      }
    }
  };

  global.OWPDBackup = OWPDBackup;
})(window);

```


---
## File: `extension/js/dashboard.js`
```js
/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    SITES: 'sites',
    THEME_MODE: 'themeMode',
    ACCENT_COLOR: 'accentColor',
    NOTIFY_OFFLINE: 'notifyOffline',
    NOTIFY_UPDATES: 'notifyUpdates',
  };

  const DEFAULT_PREFS = {
    themeMode: 'system',
    accentColor: 'carbon-orange',
    notifyOffline: true,
    notifyUpdates: true,
  };

  const FALLBACK_ACCENTS = [
    { id: 'carbon-orange', i18nKey: 'accentOrange', fallback: 'Signal Orange', color: '#e8501f' },
    { id: 'electric-cobalt', i18nKey: 'accentCobalt', fallback: 'Electric Cobalt', color: '#2563eb' },
    { id: 'emerald-mint', i18nKey: 'accentEmerald', fallback: 'Emerald Terminal', color: '#059669' },
    { id: 'amber-volt', i18nKey: 'accentAmber', fallback: 'Amber Volt', color: '#d97706' },
    { id: 'cyber-violet', i18nKey: 'accentViolet', fallback: 'Hyper Violet', color: '#7c3aed' },
    { id: 'crimson-rose', i18nKey: 'accentCrimson', fallback: 'Crimson Pulse', color: '#e11d48' },
  ];

  const THEME_CYCLE = ['system', 'light', 'dark'];
  const THEME_ICONS = { system: '◐', light: '☀', dark: '☾' };

  let state = {
    sites: [],
    prefs: { ...DEFAULT_PREFS },
    filter: 'all',
    searchQuery: '',
    activeDetailSiteId: null,
    activeDetailTab: 'overview',
    sidebarCollapsed: false,
  };

  // ---------------------------------------------------------------------------
  // Storage, URL & i18n Helpers
  // ---------------------------------------------------------------------------

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  function t(key, fallback = '', substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];

    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }

    let out = fallback || key;
    subs.forEach((val, idx) => {
      out = out.replace(`$${idx + 1}`, val);
    });
    return out;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function sanitizeSafeHref(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ''));
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch (_) {
      // invalid URL
    }
    return '#';
  }

  function validateAndNormalizeSiteUrl(rawInput) {
    const trimmed = String(rawInput || '').trim().replace(/\/+$/, '');
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      throw new Error('Bitte eine gültige URL (z. B. https://example.de) eingeben.');
    }

    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.local') ||
      host.endsWith('.test');

    if (parsed.protocol === 'http:' && !isLocalHost) {
      throw new Error('Aus Sicherheitsgründen ist für Live-Websites nur https:// zulässig.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Nur http:// (lokal) und https:// URLs werden unterstützt.');
    }

    return parsed;
  }

  function getOriginPattern(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ''));
      return `${parsed.origin}/*`;
    } catch (_) {
      return null;
    }
  }

  async function requestOriginPermission(origin) {
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      return true;
    }
    try {
      return await chrome.permissions.request({ origins: [`${origin}/*`] });
    } catch (_) {
      return false;
    }
  }

  async function removeUnusedOriginPermission(deletedUrl, remainingSites) {
    if (!chrome.permissions || typeof chrome.permissions.remove !== 'function') {
      return;
    }
    const targetPattern = getOriginPattern(deletedUrl);
    if (!targetPattern) return;

    const stillUsed = (remainingSites || []).some(
      (s) => getOriginPattern(s.url) === targetPattern
    );
    if (stillUsed) return;

    try {
      await chrome.permissions.remove({ origins: [targetPattern] });
    } catch (_) {
      // Optional permissions API kann bei festen Manifest-Host-Permissions ablehnen
    }
  }

  async function getMissingOriginPatterns(sitesList) {
    if (!chrome.permissions || typeof chrome.permissions.contains !== 'function') {
      return [];
    }
    const uniquePatterns = Array.from(
      new Set((sitesList || []).map((s) => getOriginPattern(s.url)).filter(Boolean))
    );
    const missing = [];
    for (const pattern of uniquePatterns) {
      try {
        const granted = await chrome.permissions.contains({ origins: [pattern] });
        if (!granted) {
          missing.push(pattern);
        }
      } catch (_) {
        // ignore invalid pattern
      }
    }
    return missing;
  }

  function renderPermissionPromptBanner(missingPatterns) {
    const existing = document.getElementById('owpd-permission-banner');
    if (!missingPatterns || missingPatterns.length === 0) {
      if (existing) existing.remove();
      return;
    }

    const hostContainer = document.querySelector('#db-sites-view') || document.body;
    let banner = existing;
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'owpd-permission-banner';
      banner.style.cssText =
        'margin:0 0 1.4rem;padding:1rem 1.4rem;border-radius:0.8rem;background:rgba(232,80,31,0.12);border:1px solid rgba(232,80,31,0.4);display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;font-size:1.3rem;';
      const statsEl = document.getElementById('db-stats');
      if (statsEl && statsEl.parentElement === hostContainer) {
        hostContainer.insertBefore(banner, statsEl);
      } else {
        hostContainer.prepend(banner);
      }
    }

    banner.innerHTML = `
      <span>
        <strong>${escapeHtml(t('permMissingTitle', 'Website-Berechtigungen erforderlich'))}:</strong>
        ${escapeHtml(
          t(
            'permMissingDesc',
            'Für $1 importierte Website(s) fehlt noch die Browser-Zugriffsfreigabe.',
            [missingPatterns.length]
          )
        )}
      </span>
      <button type="button" id="owpd-btn-grant-missing-perms" class="owpd-btn owpd-btn--sm owpd-btn--primary">
        ${escapeHtml(t('permGrantBtn', 'Berechtigungen jetzt freigeben'))}
      </button>
    `;

    document.getElementById('owpd-btn-grant-missing-perms')?.addEventListener('click', async () => {
      if (!chrome.permissions || typeof chrome.permissions.request !== 'function') return;
      try {
        const granted = await chrome.permissions.request({ origins: missingPatterns });
        if (granted) {
          banner.remove();
          showToast(t('permGrantedToast', 'Website-Berechtigungen freigegeben.'), 'success');
          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        } else {
          showToast(t('permDeniedToast', 'Berechtigungen wurden nicht erteilt.'), 'error');
        }
      } catch (err) {
        showToast(err.message || 'Permission request failed.', 'error');
      }
    });
  }

  async function refreshMissingPermissionsUI() {
    const missing = await getMissingOriginPatterns(state.sites);
    renderPermissionPromptBanner(missing);
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 MB';
    const mb = num / (1024 * 1024);
    return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
  }

  function debounce(fn, delayMs = 150) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delayMs);
    };
  }

  // ---------------------------------------------------------------------------
  // Sidebar Collapse Control
  // ---------------------------------------------------------------------------

  function setSidebarCollapsed(collapsed) {
    state.sidebarCollapsed = Boolean(collapsed);
    const layout = document.getElementById('db-layout');
    const toggleBtn = document.getElementById('db-sidebar-toggle');
    if (layout) {
      layout.classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
    }
    if (toggleBtn) {
      toggleBtn.textContent = state.sidebarCollapsed ? '»' : '«';
      toggleBtn.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
      toggleBtn.title = state.sidebarCollapsed
        ? t('expandSidebar', 'Sidebar aufklappen')
        : t('collapseSidebar', 'Sidebar einklappen');
    }
  }

  // ---------------------------------------------------------------------------
  // Globaler Backup-Status (Topbar-Pill & Detail-Sync)
  // ---------------------------------------------------------------------------

  function ensureTopbarBackupPill() {
    let pill = document.getElementById('owpd-topbar-backup-pill');
    if (pill) return pill;

    const sitesTopbar = document.querySelector('#db-sites-view .db-topbar');
    const checkAllBtn = document.getElementById('db-check-all');
    const targetParent = checkAllBtn?.parentElement || sitesTopbar;
    if (!targetParent) return null;

    pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'owpd-topbar-backup-pill';
    pill.className = 'owpd-btn owpd-btn--sm';
    pill.style.cssText =
      'display:none;align-items:center;gap:0.6rem;max-width:30rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;';
    pill.title = t('backupTopbarPillTitle', 'Click to open site details');

    pill.addEventListener('click', () => {
      const targetId = pill.dataset.siteId;
      if (!targetId) return;
      const targetSite = state.sites.find((s) => s.id === targetId);
      if (targetSite) {
        openSiteDetail(targetSite, { tab: 'backups' });
      }
    });

    if (checkAllBtn && checkAllBtn.parentElement === targetParent) {
      targetParent.insertBefore(pill, checkAllBtn);
    } else {
      targetParent.appendChild(pill);
    }

    return pill;
  }

  function renderGlobalBackupPill(allJobs) {
    const pill = ensureTopbarBackupPill();
    if (!pill) return;

    const jobs = Array.isArray(allJobs)
      ? allJobs
      : window.OWPDBackup && typeof window.OWPDBackup.getActiveJobs === 'function'
      ? window.OWPDBackup.getActiveJobs()
      : [];

    if (!jobs.length) {
      pill.style.display = 'none';
      pill.dataset.siteId = '';
      return;
    }

    const runningJobs = jobs.filter((j) => j.status === 'running');
    const primary = runningJobs[0] || jobs[jobs.length - 1];
    const typeLabel = primary.type === 'db' ? 'DB' : 'ZIP';

    pill.dataset.siteId = primary.siteId;
    pill.style.display = 'inline-flex';

    if (primary.status === 'running') {
      const extra = runningJobs.length > 1 ? ` (+${runningJobs.length - 1})` : '';
      pill.style.borderColor = 'var(--accent, #e8501f)';
      pill.style.color = '';
      pill.innerHTML =
        `<span style="display:inline-block;width:0.7rem;height:0.7rem;border-radius:50%;background:var(--accent, #e8501f);flex-shrink:0;"></span>` +
        `<span>Backup (${typeLabel}): <strong>${escapeHtml(primary.siteName)}</strong> · ${Number(primary.percent) || 0}%${extra}</span>`;
    } else if (primary.status === 'done') {
      pill.style.borderColor = 'var(--success, #16a34a)';
      pill.style.color = 'var(--success, #16a34a)';
      pill.textContent = t(
        'backupTopbarDone',
        '✓ Backup ($1) finished: $2',
        [typeLabel, primary.siteName]
      );
    } else {
      pill.style.borderColor = 'var(--danger, #dc2626)';
      pill.style.color = 'var(--danger, #dc2626)';
      pill.textContent = t(
        'backupTopbarError',
        '✕ Backup ($1) failed: $2',
        [typeLabel, primary.siteName]
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Lizenz-Helper
  // ---------------------------------------------------------------------------

  function hasProOrUltimate() {
    if (!window.OWPDLicense) return false;
    if (typeof window.OWPDLicense.hasPro === 'function') {
      return window.OWPDLicense.hasPro();
    }
    const lic = getLicenseState();
    return Boolean(lic.valid && (lic.plan === 'pro' || lic.plan === 'ultimate'));
  }

  function canAddSite(count) {
    return window.OWPDLicense ? window.OWPDLicense.canAddSite(count) : count < 3;
  }

  function getMaxSites() {
    return window.OWPDLicense ? window.OWPDLicense.getMaxSites() : 3;
  }

  function getLicenseState() {
    return window.OWPDLicense
      ? window.OWPDLicense.getState()
      : { valid: false, plan: 'free', plan_label: 'Free', max_sites: 3 };
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('owpd-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'owpd-toast-container';
      container.style.cssText =
        'position:fixed;bottom:1.6rem;right:1.6rem;z-index:9999;display:flex;flex-direction:column;gap:0.6rem;';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const bg =
      type === 'error'
        ? '#dc2626'
        : type === 'warning'
        ? '#d97706'
        : type === 'success'
        ? '#16a34a'
        : '#1e293b';
    toast.style.cssText = `background:${bg};color:#fff;padding:0.9rem 1.4rem;border-radius:0.8rem;font-size:1.3rem;box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:34rem;line-height:1.4;`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => toast.remove(), 4800);
  }

  function promptUpgrade(featureLabel, requiredPlan = 'Pro') {
    const suffix = t(
      'licenseUpgradePrompt',
      'is available starting with OWPD $1. Activate your license under Settings.',
      [requiredPlan]
    );
    showToast(`„${featureLabel}“ ${suffix}`, 'info');
    switchView('settings');
  }

  // ---------------------------------------------------------------------------
  // Deep-Link Handler (#site=<id> oder #site=<id>&sec=1)
  // ---------------------------------------------------------------------------

  function handleDeepLink() {
    if (window.location.hash.startsWith('#site=')) {
      const rawHash = window.location.hash.slice(6);
      const [encodedId, queryPart] = rawHash.split('&');
      const targetId = decodeURIComponent(encodedId);
      const found = state.sites.find((s) => s.id === targetId);
      if (found) {
        openSiteDetail(found, { tab: queryPart === 'sec=1' ? 'security' : 'overview' });
      }
    }
  }

  function renderDetailFileManagerSection(site) {
    if (!window.OWPDFileManager || typeof window.OWPDFileManager.renderSection !== 'function') {
      return;
    }
    window.OWPDFileManager.renderSection(site, {
      isPro: hasProOrUltimate(),
      accentColor: getActiveAccentHex(),
      promptUpgrade,
      showToast,
    });
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    if (window.OWPDBackup && typeof window.OWPDBackup.subscribe === 'function') {
      window.OWPDBackup.subscribe((changedJob, allJobs) => {
        renderGlobalBackupPill(allJobs);
        if (
          state.activeDetailSiteId &&
          (!changedJob || changedJob.siteId === state.activeDetailSiteId)
        ) {
          const activeSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (activeSite && typeof activeSite._syncBackupJobUI === 'function') {
            activeSite._syncBackupJobUI(changedJob || window.OWPDBackup.getJob(activeSite.id));
          }
        }
      });
    }

    window.addEventListener('owpd:license-changed', async () => {
      renderLicenseUI();
      renderStats();
      renderGrid();
      await refreshMissingPermissionsUI();
      if (state.activeDetailSiteId) {
        const currentSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
        if (currentSite) {
          renderDetailHeaderAndOverview(currentSite);
          renderDetailUpdatesSection(currentSite);
          renderDetailSecuritySection(currentSite);
          renderDetailBackupSection(currentSite);
          renderDetailFileManagerSection(currentSite);
        }
      }
    });

    window.addEventListener('hashchange', handleDeepLink);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      if (changes[STORAGE_KEYS.SITES]) {
        state.sites = Array.isArray(changes[STORAGE_KEYS.SITES].newValue)
          ? changes[STORAGE_KEYS.SITES].newValue
          : [];
        renderStats();
        renderGrid();
        refreshMissingPermissionsUI();
        if (state.activeDetailSiteId) {
          const updatedSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (updatedSite) {
            renderDetailHeaderAndOverview(updatedSite);
            renderDetailUpdatesSection(updatedSite);
            renderDetailSecuritySection(updatedSite);
          }
        }
      }

      if (changes[STORAGE_KEYS.THEME_MODE] || changes[STORAGE_KEYS.ACCENT_COLOR]) {
        if (changes[STORAGE_KEYS.THEME_MODE]) {
          state.prefs.themeMode = changes[STORAGE_KEYS.THEME_MODE].newValue || 'system';
        }
        if (changes[STORAGE_KEYS.ACCENT_COLOR]) {
          state.prefs.accentColor = changes[STORAGE_KEYS.ACCENT_COLOR].newValue || 'carbon-orange';
        }
        syncThemeAndAccentUI();
        if (state.activeDetailSiteId) {
          const currentSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (currentSite) {
            renderDetailSecuritySection(currentSite);
            renderDetailBackupSection(currentSite);
            renderDetailFileManagerSection(currentSite);
          }
        }
      }
    });

    await loadData();
    syncThemeAndAccentUI();
    bindNavigation();
    bindTopbarAndDetailView();
    bindSettingsControls();
    bindLicenseControls();
    bindJsonExportImportControls();

    renderLicenseUI();
    renderStats();
    renderGrid();
    renderGlobalBackupPill();
    await refreshMissingPermissionsUI();
    handleDeepLink();
  });

  async function loadData() {
    const data = await storageGet([
      STORAGE_KEYS.SITES,
      STORAGE_KEYS.THEME_MODE,
      STORAGE_KEYS.ACCENT_COLOR,
      STORAGE_KEYS.NOTIFY_OFFLINE,
      STORAGE_KEYS.NOTIFY_UPDATES,
    ]);

    const rawSites = Array.isArray(data[STORAGE_KEYS.SITES]) ? data[STORAGE_KEYS.SITES] : [];

    // Einmalige Bereinigung alter installedPlugins-/installedThemes-Altlasten im Storage
    let hadLegacyBlobs = false;
    state.sites = rawSites.map((site) => {
      if (!site || typeof site !== 'object') return site;
      if ('installedPlugins' in site || 'installedThemes' in site) {
        hadLegacyBlobs = true;
        const cleaned = { ...site };
        delete cleaned.installedPlugins;
        delete cleaned.installedThemes;
        return cleaned;
      }
      return site;
    });

    if (hadLegacyBlobs) {
      await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
    }

    state.prefs = {
      themeMode: data[STORAGE_KEYS.THEME_MODE] || DEFAULT_PREFS.themeMode,
      accentColor: data[STORAGE_KEYS.ACCENT_COLOR] || DEFAULT_PREFS.accentColor,
      notifyOffline:
        data[STORAGE_KEYS.NOTIFY_OFFLINE] !== undefined
          ? Boolean(data[STORAGE_KEYS.NOTIFY_OFFLINE])
          : DEFAULT_PREFS.notifyOffline,
      notifyUpdates:
        data[STORAGE_KEYS.NOTIFY_UPDATES] !== undefined
          ? Boolean(data[STORAGE_KEYS.NOTIFY_UPDATES])
          : DEFAULT_PREFS.notifyUpdates,
    };
  }

  // ---------------------------------------------------------------------------
  // Theme & Akzentfarben
  // ---------------------------------------------------------------------------

  function getAccentOptions() {
    if (window.OWPD_ACCENTS && typeof window.OWPD_ACCENTS === 'object') {
      return Object.entries(window.OWPD_ACCENTS).map(([id, cfg]) => ({
        id,
        i18nKey: cfg.labelKey || cfg.i18nKey || '',
        fallback: cfg.label || cfg.name || id,
        color: cfg.swatch || cfg.primary || cfg.light?.primary || '#e8501f',
      }));
    }
    return FALLBACK_ACCENTS;
  }

  function getActiveAccentHex() {
    const currentId = state.prefs.accentColor || 'carbon-orange';
    const match = getAccentOptions().find((opt) => opt.id === currentId);
    return match ? match.color : '#e8501f';
  }

  function renderAccentSwatches() {
    const grid = document.getElementById('settings-accent-grid');
    if (!grid) return;

    const currentAccent = state.prefs.accentColor || 'carbon-orange';
    const options = getAccentOptions();

    grid.innerHTML = options
      .map((opt) => {
        const isActive = opt.id === currentAccent;
        const label = opt.i18nKey ? t(opt.i18nKey, opt.fallback) : opt.fallback;
        return `
          <button
            type="button"
            class="owpd-swatch-btn ${isActive ? 'owpd-swatch-btn--active' : ''}"
            data-accent="${escapeHtml(opt.id)}"
          >
            <span class="owpd-swatch-btn__dot" style="background-color:${escapeHtml(opt.color)};"></span>
            <span>${escapeHtml(label)}</span>
          </button>
        `;
      })
      .join('');
  }

  function syncThemeAndAccentUI() {
    if (typeof window.applyThemeAndAccent === 'function') {
      window.applyThemeAndAccent(state.prefs.themeMode, state.prefs.accentColor);
    } else if (window.OWPDThemes && typeof window.OWPDThemes.applyTheme === 'function') {
      window.OWPDThemes.applyTheme(state.prefs.themeMode, state.prefs.accentColor);
    } else {
      document.documentElement.dataset.theme = state.prefs.themeMode;
      document.documentElement.dataset.accent = state.prefs.accentColor;
    }

    const themeToggle = document.getElementById('db-theme-toggle');
    if (themeToggle) {
      themeToggle.textContent = THEME_ICONS[state.prefs.themeMode] || '◐';
      themeToggle.title = `${t('toggleTheme', 'Switch theme')} (${t('theme_' + state.prefs.themeMode, state.prefs.themeMode)})`;
    }

    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      const active = btn.dataset.themeChoice === state.prefs.themeMode;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('owpd-segmented__btn--active', active);
    });

    renderAccentSwatches();
  }

  // ---------------------------------------------------------------------------
  // Lizenz-UI
  // ---------------------------------------------------------------------------

  function renderLicenseUI() {
    const lic = getLicenseState();
    const maxSites = getMaxSites();

    const badge = document.getElementById('db-plan-badge');
    if (badge) {
      badge.textContent = lic.plan_label || 'Free';
      badge.dataset.plan = lic.plan || 'free';
    }

    const statusBox = document.getElementById('settings-license-status');
    const keyInput = document.getElementById('setting-license-key');
    const revalidateBtn = document.getElementById('btn-revalidate-license');
    const deactivateBtn = document.getElementById('btn-deactivate-license');

    if (keyInput && lic.license_key && !keyInput.value) {
      keyInput.value = lic.license_key;
    }

    if (statusBox) {
      if (lic.valid) {
        const maxLabel =
          maxSites >= 9999
            ? t('licenseUnlimited', 'Unlimited')
            : `${maxSites} ${t('licenseSitesUnit', 'sites')}`;
        const expiryText = lic.expires_at
          ? `${t('licenseActiveUntil', 'Active until')}: ${lic.expires_at} (${t('licenseMonthlySub', 'monthly Ko-fi Membership')})`
          : t('licenseLifetime', 'Unlimited license');

        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(22,163,74,0.12);border:1px solid rgba(22,163,74,0.35);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseActivePrefix', '● Active: OWPD'))} ${escapeHtml(lic.plan_label)}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseLimitLabel', 'Site limit'))}: ${escapeHtml(maxLabel)} ·
              ${escapeHtml(t('licenseDevicesLabel', 'Devices'))}: ${Number(lic.used_activations) || 0} / ${Number(lic.max_activations) || 0} ·
              ${escapeHtml(expiryText)}
            </span>
          </div>
        `;
      } else {
        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseFreeTitle', 'Plan: OWPD Free (max. 3 sites)'))}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseFreeDesc', 'Upgrade with a monthly Ko-fi Membership to Pro (6 sites + DB & Files Backups + Security Audit) or Ultimate (Unlimited sites + all Pro features).'))}
            </span>
          </div>
        `;
      }
    }

    if (revalidateBtn) revalidateBtn.hidden = !lic.license_key;
    if (deactivateBtn) deactivateBtn.hidden = !lic.valid;
  }

  function bindLicenseControls() {
    const keyInput = document.getElementById('setting-license-key');
    const activateBtn = document.getElementById('btn-activate-license');
    const revalidateBtn = document.getElementById('btn-revalidate-license');
    const deactivateBtn = document.getElementById('btn-deactivate-license');

    if (activateBtn && keyInput) {
      activateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        const rawKey = keyInput.value.trim();
        activateBtn.disabled = true;
        const orig = activateBtn.textContent;
        activateBtn.textContent = '...';

        const res = await window.OWPDLicense.activate(rawKey);
        activateBtn.disabled = false;
        activateBtn.textContent = orig;

        if (res.ok) {
          showToast(
            t('licenseActivatedToast', 'OWPD $1 activated!', [res.state.plan_label]),
            'success'
          );
          renderLicenseUI();
          await refreshMissingPermissionsUI();
          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        } else {
          showToast(res.message || 'Invalid license key.', 'error');
        }
      });
    }

    if (revalidateBtn) {
      revalidateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        revalidateBtn.disabled = true;
        const res = await window.OWPDLicense.revalidate();
        revalidateBtn.disabled = false;

        if (res.ok) {
          showToast(
            t('licenseRefreshedToast', 'License status successfully refreshed.'),
            'success'
          );
        } else {
          showToast(res.message || 'License inactive.', 'error');
        }
        renderLicenseUI();
      });
    }

    if (deactivateBtn) {
      deactivateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        await window.OWPDLicense.deactivateLocal();
        if (keyInput) keyInput.value = '';
        showToast(
          t('licenseRemovedToast', 'License removed from this device (Free mode).'),
          'info'
        );
        renderLicenseUI();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Sidebar Navigation & Views
  // ---------------------------------------------------------------------------

  function switchView(filter) {
    state.filter = filter;
    state.activeDetailSiteId = null;

    setSidebarCollapsed(false);

    if (window.location.hash.startsWith('#site=')) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.classList.toggle('db-nav__item--active', btn.dataset.filter === filter);
    });

    const sitesView = document.getElementById('db-sites-view');
    const detailView = document.getElementById('db-detail-view');
    const settingsView = document.getElementById('db-settings-view');

    if (detailView) detailView.hidden = true;

    if (filter === 'settings') {
      if (sitesView) sitesView.hidden = true;
      if (settingsView) settingsView.hidden = false;
      renderLicenseUI();
    } else {
      if (sitesView) sitesView.hidden = false;
      if (settingsView) settingsView.hidden = true;
      renderGrid();
      refreshMissingPermissionsUI();
    }
  }

  function closeSiteDetail() {
    switchView(state.filter === 'settings' ? 'all' : state.filter);
  }

  function bindNavigation() {
    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.filter || 'all');
      });
    });

    const sidebarToggle = document.getElementById('db-sidebar-toggle');
    if (sidebarToggle) {
      sidebarToggle.addEventListener('click', () => {
        setSidebarCollapsed(!state.sidebarCollapsed);
      });
    }

    const themeToggle = document.getElementById('db-theme-toggle');
    if (themeToggle) {
      themeToggle.addEventListener('click', async () => {
        const next = THEME_CYCLE[(THEME_CYCLE.indexOf(state.prefs.themeMode) + 1) % THEME_CYCLE.length];
        state.prefs.themeMode = next;
        await storageSet({ [STORAGE_KEYS.THEME_MODE]: next });
        syncThemeAndAccentUI();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Detail Sub-Navigation Tabs
  // ---------------------------------------------------------------------------

  function switchDetailTab(tabName) {
    state.activeDetailTab = tabName;

    document.querySelectorAll('#db-detail-subnav .owpd-detail-subnav__item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.detailTab === tabName);
    });

    document.querySelectorAll('#db-detail-view .owpd-detail-tab-panel').forEach((panel) => {
      panel.hidden = panel.dataset.detailPanel !== tabName;
    });
  }

  function updateDetailSubnavAvailability(isNewSite) {
    const subnav = document.getElementById('db-detail-subnav');
    if (!subnav) return;

    subnav.querySelectorAll('.owpd-detail-subnav__item').forEach((btn) => {
      const tab = btn.dataset.detailTab;
      if (isNewSite && tab !== 'settings') {
        btn.disabled = true;
        btn.style.opacity = '0.45';
        btn.style.cursor = 'not-allowed';
      } else {
        btn.disabled = false;
        btn.style.opacity = '';
        btn.style.cursor = '';
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Topbar, Suche & Detail-View
  // ---------------------------------------------------------------------------

  function bindTopbarAndDetailView() {
    const searchInput = document.getElementById('db-search');
    if (searchInput) {
      const handleSearch = debounce((val) => {
        state.searchQuery = val.trim().toLowerCase();
        renderGrid();
      }, 150);

      searchInput.addEventListener('input', (e) => {
        handleSearch(e.target.value);
      });
    }

    const addBtn = document.getElementById('db-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (!canAddSite(state.sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [state.sites.length, getMaxSites(), nextPlan]
            ),
            'error'
          );
          switchView('settings');
          return;
        }
        openSiteDetail(null, { tab: 'settings' });
      });
    }

    const checkAllBtn = document.getElementById('db-check-all');
    if (checkAllBtn) {
      checkAllBtn.addEventListener('click', async () => {
        checkAllBtn.disabled = true;
        const origText = checkAllBtn.textContent;
        checkAllBtn.textContent = t('checkingAll', 'Checking all...');
        await chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        checkAllBtn.disabled = false;
        checkAllBtn.textContent = origText;
      });
    }

    const backBtn = document.getElementById('db-detail-back');
    if (backBtn) {
      backBtn.addEventListener('click', closeSiteDetail);
    }
// 1-Click Pairing Code Events
    const pairingInput = document.getElementById('field-pairing-code');
    const pairingBtn = document.getElementById('btn-apply-pairing');

    function applyPairingCode(rawInput) {
      const raw = String(rawInput || '').trim();
      if (!raw.startsWith('OWPD1:')) {
        showToast('Ungültiger Pairing-Code (muss mit OWPD1: beginnen).', 'error');
        return false;
      }

      let data;
      try {
        const jsonStr = atob(raw.slice(6));
        data = JSON.parse(jsonStr);
      } catch (_) {
        showToast('Pairing-Code konnte nicht gelesen werden.', 'error');
        return false;
      }

      if (!data || !data.url || !data.username || !data.appPassword) {
        showToast('Pairing-Code ist unvollständig.', 'error');
        return false;
      }

      const nameEl = document.getElementById('field-name');
      const urlEl = document.getElementById('field-url');
      const userEl = document.getElementById('field-username');
      const passEl = document.getElementById('field-app-password');

      if (nameEl && !nameEl.value.trim()) nameEl.value = data.name || '';
      if (urlEl) urlEl.value = data.url;
      if (userEl) userEl.value = data.username;
      if (passEl) passEl.value = data.appPassword;
      if (pairingInput) pairingInput.value = '';

      showToast('✓ Zugangsdaten übernommen! Jetzt speichern & verbinden.', 'success');
      return true;
    }

    if (pairingBtn && pairingInput) {
      pairingBtn.addEventListener('click', () => applyPairingCode(pairingInput.value));
      pairingInput.addEventListener('paste', (e) => {
        const text = e.clipboardData?.getData('text') || '';
        if (text.trim().startsWith('OWPD1:')) {
          e.preventDefault();
          applyPairingCode(text);
        }
      });
    }
    document.querySelectorAll('#db-detail-subnav .owpd-detail-subnav__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        switchDetailTab(btn.dataset.detailTab || 'overview');
      });
    });

    document.addEventListener('keydown', (e) => {
      const detailView = document.getElementById('db-detail-view');
      if (e.key === 'Escape' && detailView && !detailView.hidden) {
        closeSiteDetail();
      }
    });

    const form = document.getElementById('site-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const id = document.getElementById('field-id').value;
        if (!id && !canAddSite(state.sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [state.sites.length, getMaxSites(), nextPlan]
            ),
            'error'
          );
          return;
        }

        let parsedUrl;
        try {
          parsedUrl = validateAndNormalizeSiteUrl(document.getElementById('field-url').value);
        } catch (err) {
          showToast(err.message, 'error');
          return;
        }

        const cleanUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
        await requestOriginPermission(parsedUrl.origin);

        const existing = id ? state.sites.find((s) => s.id === id) : null;
        const finalId = id || 'site-' + Date.now().toString(36);

        const siteData = {
          ...(existing || {}),
          id: finalId,
          name: document.getElementById('field-name').value.trim() || cleanUrl,
          category: document.getElementById('field-category').value.trim(),
          url: cleanUrl,
          username: document.getElementById('field-username').value.trim(),
          appPassword: document.getElementById('field-app-password').value.trim(),
          notes: document.getElementById('field-notes').value.trim(),
          updatedAt: Date.now(),
        };

        const latestData = await storageGet([STORAGE_KEYS.SITES]);
        const currentSites = Array.isArray(latestData[STORAGE_KEYS.SITES]) ? latestData[STORAGE_KEYS.SITES] : state.sites;

        if (id) {
          const idx = currentSites.findIndex((s) => s.id === id);
          if (idx !== -1) {
            currentSites[idx] = { ...currentSites[idx], ...siteData };
          } else {
            currentSites.push(siteData);
          }
        } else {
          siteData.createdAt = Date.now();
          currentSites.push(siteData);
        }

        state.sites = currentSites;
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (existing && existing.url && existing.url !== cleanUrl) {
          await removeUnusedOriginPermission(existing.url, state.sites);
        }
        renderStats();
        renderGrid();
        await refreshMissingPermissionsUI();
        openSiteDetail(siteData, { tab: id ? state.activeDetailTab : 'overview' });
        showToast(t('save', 'Saved'), 'success');
        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: finalId });
      });
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        if (
          window.OWPDBackup &&
          typeof window.OWPDBackup.isSiteRunning === 'function' &&
          window.OWPDBackup.isSiteRunning(id)
        ) {
          showToast(
            t('backupCannotDeleteRunning', 'A backup is currently running for this site.'),
            'error'
          );
          return;
        }
        if (!confirm(t('confirmDelete', 'Really delete this installation?'))) return;
        const latestData = await storageGet([STORAGE_KEYS.SITES]);
        const currentSites = Array.isArray(latestData[STORAGE_KEYS.SITES]) ? latestData[STORAGE_KEYS.SITES] : state.sites;
        const deletedSite = currentSites.find((s) => s.id === id);
        state.sites = currentSites.filter((s) => s.id !== id);
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (deletedSite && deletedSite.url) {
          await removeUnusedOriginPermission(deletedSite.url, state.sites);
        }
        closeSiteDetail();
        renderStats();
        renderGrid();
        await refreshMissingPermissionsUI();
        showToast(t('deleteSite', 'Delete installation'), 'info');
      });
    }

    const checkBtn = document.getElementById('modal-check-btn');
    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        checkBtn.disabled = true;
        const origText = checkBtn.textContent;
        checkBtn.textContent = t('testingStatus', 'Checking...');
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: id });
        checkBtn.disabled = false;
        checkBtn.textContent = origText;
        if (res && res.site) {
          openSiteDetail(res.site, { tab: state.activeDetailTab });
        }
      });
    }

    document.body.addEventListener('click', (e) => {
      const proUpsellBtn = e.target.closest('[data-action="upsell-security"]');
      if (proUpsellBtn) {
        promptUpgrade(t('securityAuditTitle', 'Security Audit (WPVulnerability)'), 'Pro');
        return;
      }

      const secBadgeBtn = e.target.closest('[data-open-security]');
      if (secBadgeBtn) {
        const siteId = secBadgeBtn.dataset.openSecurity;
        const site = state.sites.find((s) => s.id === siteId);
        if (site) openSiteDetail(site, { tab: 'security' });
        return;
      }

      const detailsBtn = e.target.closest('[data-open-details], [data-edit-site], [data-action="edit"], [data-action="details"]');
      if (detailsBtn) {
        const siteId = detailsBtn.dataset.openDetails || detailsBtn.dataset.editSite || detailsBtn.dataset.id;
        const site = state.sites.find((s) => s.id === siteId);
        if (site) openSiteDetail(site, { tab: 'overview' });
        return;
      }

      const loginBtn = e.target.closest('[data-action="autologin"]');
      if (loginBtn) {
        const siteId = loginBtn.dataset.siteId || loginBtn.dataset.id;
        const origText = loginBtn.textContent;
        loginBtn.disabled = true;
        loginBtn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId }, (res) => {
          loginBtn.disabled = false;
          loginBtn.textContent = origText;
          if (chrome.runtime.lastError || !res?.ok) {
            showToast(
              t(
                'loginFailed',
                '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                [res?.error || chrome.runtime.lastError?.message || 'Error']
              ),
              'error'
            );
          }
        });
      }
    });
  }

  function renderDetailHeaderAndOverview(site) {
    const badgesEl = document.getElementById('modal-header-badges');
    const overviewEl = document.getElementById('modal-overview-details');
    const updatesSubnavBadge = document.getElementById('subnav-badge-updates');
    const securitySubnavBadge = document.getElementById('subnav-badge-security');

    if (!site || !site.id) {
      if (badgesEl) badgesEl.innerHTML = '';
      if (overviewEl) overviewEl.innerHTML = '';
      return;
    }

    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';
    const updatesTotal = getTotalUpdatesCount(site);
    const vulnsTotal = getSiteVulnCount(site);

    if (updatesSubnavBadge) {
      updatesSubnavBadge.textContent = String(updatesTotal);
      updatesSubnavBadge.className = `owpd-badge ${
        updatesTotal > 0 ? 'owpd-badge--updates' : 'owpd-badge--neutral'
      }`;
    }

    if (securitySubnavBadge) {
      securitySubnavBadge.textContent = hasProOrUltimate() ? String(vulnsTotal) : 'PRO';
      securitySubnavBadge.className = `owpd-badge ${
        !hasProOrUltimate()
          ? 'owpd-badge--neutral'
          : vulnsTotal > 0
          ? 'owpd-badge--danger'
          : 'owpd-badge--online'
      }`;
    }

    const statusBadge = renderStatusBadge(site);
    const wpBadge = site.wpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
      : '';
    const phpBadge = site.phpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
      : '';
    const bricksBadge = site.bricksActive
      ? `<span class="owpd-badge owpd-badge--neutral">Bricks${site.bricksVersion ? ` ${escapeHtml(site.bricksVersion)}` : ''}</span>`
      : '';
    const lastCheckBadge = `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(
      t('lastCheck', 'Letzter Check: $1', [formattedDate])
    )}</span>`;

    if (badgesEl) {
      badgesEl.innerHTML = `${statusBadge}${wpBadge}${phpBadge}${bricksBadge}${lastCheckBadge}`;
    }

    if (overviewEl) {
      const cleanUrl = site.url.replace(/\/+$/, '');
      const safeCleanHref = sanitizeSafeHref(`${cleanUrl}/`);
      const companionBadge = site.companionActive
        ? `<span class="owpd-badge owpd-badge--online">OWPD Companion aktiv</span>`
        : `<span class="owpd-badge owpd-badge--neutral">Nur HTTP-Check</span>`;

      overviewEl.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.6rem;">
            <div>
              <strong style="font-size: 1.45rem;">${escapeHtml(t('detailOverviewTitle', 'Installations-Übersicht'))}</strong>
              <div style="font-size: 1.2rem; color: var(--text-muted); margin-top: 0.2rem;">
                <a href="${escapeHtml(safeCleanHref)}" target="_blank" rel="noopener" style="color: inherit; font-family: var(--font-mono);">${escapeHtml(cleanUrl)}</a>
                ${site.category ? ` · <span style="color: var(--primary); font-family: var(--font-mono); text-transform: uppercase;">${escapeHtml(site.category)}</span>` : ''}
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 0.8rem;">
              ${companionBadge}
              <button type="button" id="overview-btn-refresh" class="owpd-btn owpd-btn--sm">↻ ${escapeHtml(t('testStatusNow', 'Jetzt prüfen'))}</button>
            </div>
          </div>

          <div class="owpd-sec-kpis" style="margin-bottom: 1.8rem;">
            <div class="owpd-sec-kpi" style="cursor: pointer;" data-jump-tab="updates">
              <div class="owpd-sec-kpi__label">${escapeHtml(t('detailTabUpdates', 'Updates'))}</div>
              <div class="owpd-sec-kpi__val" style="color: ${updatesTotal > 0 ? 'var(--warning)' : 'var(--success)'};">${Number(updatesTotal) || 0}</div>
            </div>
            <div class="owpd-sec-kpi" style="cursor: pointer;" data-jump-tab="security">
              <div class="owpd-sec-kpi__label">${escapeHtml(t('detailTabSecurity', 'Sicherheit'))}</div>
              <div class="owpd-sec-kpi__val" style="color: ${!hasProOrUltimate() ? 'var(--text-muted)' : vulnsTotal > 0 ? 'var(--danger)' : 'var(--success)'};">${hasProOrUltimate() ? `${Number(vulnsTotal) || 0} Vulns` : 'PRO'}</div>
            </div>
            <div class="owpd-sec-kpi">
              <div class="owpd-sec-kpi__label">WordPress / PHP</div>
              <div class="owpd-sec-kpi__val">${escapeHtml(site.wpVersion || '–')} / ${escapeHtml(site.phpVersion || '–')}</div>
            </div>
            <div class="owpd-sec-kpi">
              <div class="owpd-sec-kpi__label">HTTP Status</div>
              <div class="owpd-sec-kpi__val">${escapeHtml(site.httpCode ? String(site.httpCode) : '–')}</div>
            </div>
          </div>

          <div style="display: flex; flex-direction: column; flex: 1; padding: 1.4rem; background: var(--bg-surface-alt); border: 1px solid var(--border-color); border-radius: var(--radius-md);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.8rem;">
              <strong style="font: 500 1.05rem var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted);">${escapeHtml(t('labelNotes', 'Notizen'))}</strong>
              <button type="button" class="owpd-btn owpd-btn--sm" data-jump-tab="settings">${escapeHtml(t('edit', 'Bearbeiten'))}</button>
            </div>
            <div style="font-size: 1.3rem; white-space: pre-wrap; color: ${site.notes ? 'var(--text-main)' : 'var(--text-muted)'};">
              ${site.notes ? escapeHtml(site.notes) : escapeHtml(t('noNotesHint', 'Keine Notizen hinterlegt.'))}
            </div>
          </div>
        </div>
      `;

      overviewEl.querySelectorAll('[data-jump-tab]').forEach((el) => {
        el.addEventListener('click', () => switchDetailTab(el.dataset.jumpTab));
      });

      document.getElementById('overview-btn-refresh')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
        btn.disabled = false;
        if (res && res.site) {
          openSiteDetail(res.site, { tab: state.activeDetailTab });
        }
      });
    }
  }

  function renderDetailUpdatesSection(site) {
    const detailsEl = document.getElementById('modal-live-details');
    if (!detailsEl) return;

    if (!site || !site.id) {
      detailsEl.innerHTML = '';
      return;
    }

    if (window.OWPDUpdater && typeof window.OWPDUpdater.renderSection === 'function') {
      window.OWPDUpdater.renderSection(detailsEl, site, {
        hasPro: hasProOrUltimate(),
        onPromptUpgrade: (label, requiredPlan) => promptUpgrade(label, requiredPlan),
        onNotify: (msg, type) => showToast(msg, type),
        onSiteUpdated: (updatedSite) => {
          if (updatedSite && updatedSite.id === state.activeDetailSiteId) {
            openSiteDetail(updatedSite, { tab: 'updates' });
          }
        },
      });
    }
  }

  function openSiteDetail(site = null, options = {}) {
    const sitesView = document.getElementById('db-sites-view');
    const settingsView = document.getElementById('db-settings-view');
    const detailView = document.getElementById('db-detail-view');
    if (!detailView) return;

    state.activeDetailSiteId = site ? site.id : null;

    setSidebarCollapsed(true);

    document.getElementById('modal-title').textContent = site
      ? site.name
      : t('modalNewSite', 'New WordPress Installation');
    document.getElementById('field-id').value = site ? site.id : '';
    document.getElementById('field-name').value = site ? site.name || '' : '';
    document.getElementById('field-category').value = site ? site.category || '' : '';
    document.getElementById('field-url').value = site ? site.url || '' : 'https://';
    document.getElementById('field-username').value = site ? site.username || '' : '';
    document.getElementById('field-app-password').value = site ? site.appPassword || '' : '';
const pairingCodeEl = document.getElementById('field-pairing-code');
    if (pairingCodeEl) pairingCodeEl.value = '';
    
    const notesEl = document.getElementById('field-notes');
    if (notesEl) {
      notesEl.value = site ? site.notes || '' : '';
    }

    const topbarActions = document.getElementById('detail-topbar-actions');
    if (topbarActions) {
      if (site && site.url) {
        const cleanUrl = site.url.replace(/\/+$/, '');
        const safeAdminHref = sanitizeSafeHref(`${cleanUrl}/wp-admin/`);
        const safeFrontHref = sanitizeSafeHref(`${cleanUrl}/`);
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        topbarActions.innerHTML = `
          ${
            hasAutoLogin
              ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
              : ''
          }
          <a href="${escapeHtml(safeAdminHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('adminShort', 'Admin'))}</a>
          <a href="${escapeHtml(safeFrontHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">Frontend ↗</a>
        `;
      } else {
        topbarActions.innerHTML = '';
      }
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    const checkBtn = document.getElementById('modal-check-btn');
    if (deleteBtn) deleteBtn.hidden = !site;
    if (checkBtn) checkBtn.hidden = !site;

    updateDetailSubnavAvailability(!site);
    renderDetailHeaderAndOverview(site);
    renderDetailUpdatesSection(site);
    renderDetailSecuritySection(site);
    renderDetailBackupSection(site);
    renderDetailFileManagerSection(site);

    const targetTab = !site
      ? 'settings'
      : options.scrollToSecurity
      ? 'security'
      : options.tab || 'overview';
    switchDetailTab(targetTab);

    if (sitesView) sitesView.hidden = true;
    if (settingsView) settingsView.hidden = true;
    detailView.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: WPVulnerability Security Audit
  // ---------------------------------------------------------------------------

  function renderDetailSecuritySection(site) {
    const secWrapper = document.getElementById('modal-security-section');
    if (!secWrapper) return;

    if (!site || !site.id) {
      secWrapper.innerHTML = '';
      return;
    }

    const isPro = hasProOrUltimate();
    const accentColor = getActiveAccentHex();

    if (!isPro) {
      secWrapper.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem; gap: 0.8rem;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('securityAuditTitle', 'Security & Vulnerabilities'))}</strong>
            <span class="owpd-badge" style="background: color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 16%, transparent); color: var(--accent, ${escapeHtml(accentColor)}); border: 1px solid color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 45%, transparent); font-weight: 600;">Pro Feature</span>
          </div>
          <p style="margin: 0 0 1.4rem; font-size: 1.3rem; color: var(--text-muted);">
            ${escapeHtml(t('securityProTeaserDesc', 'Automatically scan WordPress Core, all installed plugins, and themes against the WPVulnerability database (CVE & CVSS scores).'))}
          </p>
          <div>
            <button type="button" id="modal-btn-unlock-security" class="owpd-btn owpd-btn--sm owpd-btn--primary">
              ${escapeHtml(t('securityUnlockBtn', 'Unlock Security Audit'))}
            </button>
          </div>
        </div>
      `;

      document.getElementById('modal-btn-unlock-security')?.addEventListener('click', () => {
        promptUpgrade(t('securityAuditTitle', 'Security & Vulnerabilities'), 'Pro');
      });
      return;
    }

    const sec = site.security || null;
    const rawCounts = sec?.counts || {};
    const counts = {
      total: Number(rawCounts.total) || 0,
      critical: Number(rawCounts.critical) || 0,
      high: Number(rawCounts.high) || 0,
      medium: Number(rawCounts.medium) || 0,
      low: Number(rawCounts.low) || 0,
      core: Number(rawCounts.core) || 0,
      plugins: Number(rawCounts.plugins) || 0,
      themes: Number(rawCounts.themes) || 0,
    };
    const items = Array.isArray(sec?.items) ? sec.items : [];

    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const scannedDate = sec?.scannedAt
      ? new Date(sec.scannedAt).toLocaleString(dateLocale)
      : t('securityNeverScanned', 'Not scanned yet');

    const statusPillHtml = !site.companionActive
      ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(t('securityRequiresCompanion', 'Companion required'))}</span>`
      : !sec
      ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(t('statusUnchecked', 'Unchecked'))}</span>`
      : counts.total === 0
      ? `<span class="owpd-badge owpd-badge--online">${escapeHtml(t('securityNoVulnsShort', '0 Vulns · Secure'))}</span>`
      : `<span class="owpd-badge ${counts.critical > 0 || counts.high > 0 ? 'owpd-badge--danger' : 'owpd-badge--updates'}">${escapeHtml(
          counts.total === 1
            ? t('vulnSingle', '1 Vulnerability')
            : t('vulnPlural', '$1 Vulnerabilities', [counts.total])
        )}</span>`;

    const coreKpiVal = !sec
      ? '–'
      : counts.core > 0
      ? `<span style="color:var(--danger);">${counts.core} ${escapeHtml(t('vulnShort', 'Vulns'))}</span>`
      : `<span style="color:var(--success);">✓ OK</span>`;

    const pluginsKpiVal = !sec
      ? '–'
      : `${counts.plugins} / ${Number(sec.pluginsScanned) || 0}`;

    const themesKpiVal = !sec
      ? '–'
      : `${counts.themes} / ${Number(sec.themesScanned) || 0}`;

    const cvssKpiVal = sec?.maxCvss ? Number(sec.maxCvss).toFixed(1) : '–';

    const vulnItemsHtml = items
      .map((v, idx) => {
        const typeLabel =
          v.type === 'core' ? 'Core' : v.type === 'theme' ? 'Theme' : 'Plugin';
        const fixLabel = v.fixedVersion
          ? `${escapeHtml(v.installedVersion)} → ${escapeHtml(t('securityFixedIn', 'Fixed in $1', [v.fixedVersion]))}`
          : `${escapeHtml(v.installedVersion)} · ${escapeHtml(t('securityNoPatch', 'No patch available'))}`;
        const cveText = Array.isArray(v.cves) && v.cves.length > 0 ? v.cves.join(', ') : 'WPVDB';
        const cvssText = v.cvss ? ` ${Number(v.cvss).toFixed(1)}` : '';
        const safeAdvisoryHref = sanitizeSafeHref(v.advisoryUrl);

        return `
          <details class="owpd-vuln-item" ${idx === 0 ? 'open' : ''}>
            <summary class="owpd-vuln-item__summary">
              <div class="owpd-vuln-item__left">
                <span class="owpd-sev-pill owpd-sev-pill--${escapeHtml(v.severity)}">
                  ${escapeHtml(String(v.severity || 'medium').toUpperCase())}${escapeHtml(cvssText)}
                </span>
                <span class="owpd-vuln-item__title">${escapeHtml(v.componentName)}</span>
                <span class="owpd-badge owpd-badge--neutral">${escapeHtml(typeLabel)}</span>
              </div>
              <span class="owpd-vuln-item__meta">${fixLabel}</span>
            </summary>
            <div class="owpd-vuln-item__body">
              <div>${escapeHtml(v.description || v.title)}</div>
              <div class="owpd-vuln-item__footer">
                <span>${escapeHtml(cveText)}</span>
                ${
                  safeAdvisoryHref !== '#'
                    ? `<a href="${escapeHtml(safeAdvisoryHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">WPVulnerability Advisory ↗</a>`
                    : ''
                }
              </div>
            </div>
          </details>
        `;
      })
      .join('');

    secWrapper.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.8rem; margin-bottom: 1.4rem;">
          <div style="display: flex; align-items: center; gap: 0.8rem; flex-wrap: wrap;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('securityAuditTitle', 'Security & Vulnerabilities'))}</strong>
            ${statusPillHtml}
          </div>
          <div style="display: flex; align-items: center; gap: 0.8rem;">
            <span style="font-size: 1.15rem; color: var(--text-muted); font-family: var(--font-mono);">
              ${escapeHtml(scannedDate)}
            </span>
            <button
              type="button"
              id="modal-btn-scan-security"
              class="owpd-btn owpd-btn--sm"
              ${!site.companionActive ? 'disabled' : ''}
            >
              ⛨ ${escapeHtml(t('securityScanNowBtn', 'Scan now'))}
            </button>
          </div>
        </div>

        <div class="owpd-sec-kpis">
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">WordPress Core</div>
            <div class="owpd-sec-kpi__val">${coreKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Plugins (Vuln / Total)</div>
            <div class="owpd-sec-kpi__val">${pluginsKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Themes (Vuln / Total)</div>
            <div class="owpd-sec-kpi__val">${themesKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Max CVSS</div>
            <div class="owpd-sec-kpi__val">${cvssKpiVal}</div>
          </div>
        </div>

        ${
          !site.companionActive
            ? `<div style="font-size: 1.25rem; color: var(--text-muted);">
                ${escapeHtml(t('securityCompanionMissingHint', 'Connect OWPD Companion with an Application Password to run vulnerability scans.'))}
              </div>`
            : items.length > 0
            ? `<div class="owpd-vuln-list">${vulnItemsHtml}</div>`
            : sec
            ? `<div style="color: var(--success); font-size: 1.3rem;">
                ✓ ${escapeHtml(t('securityAllCleanMsg', 'No known vulnerabilities found in Core, Plugins, or Themes (Source: WPVulnerability).'))}
              </div>`
            : `<div style="font-size: 1.25rem; color: var(--text-muted);">
                ${escapeHtml(t('securityReadyHint', 'Click "Scan now" to check installed components against WPVulnerability.'))}
              </div>`
        }
      </div>
    `;

    const scanBtn = document.getElementById('modal-btn-scan-security');
    if (scanBtn) {
      scanBtn.addEventListener('click', async () => {
        scanBtn.disabled = true;
        const origText = scanBtn.textContent;
        scanBtn.textContent = t('securityScanning', 'Scanning...');

        const res = await chrome.runtime.sendMessage({
          type: 'SCAN_SITE_SECURITY',
          siteId: site.id,
          forceRefresh: true,
        });

        scanBtn.disabled = false;
        scanBtn.textContent = origText;

        if (res && res.ok && res.site) {
          renderDetailHeaderAndOverview(res.site);
          renderDetailSecuritySection(res.site);
          showToast(t('securityScanCompleteToast', 'Security audit completed.'), 'success');
        } else {
          showToast(t('securityScanFailedToast', 'Security scan failed.'), 'error');
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: Database (.sql.gz) & Files (.zip) Backups
  // ---------------------------------------------------------------------------

  function renderDetailBackupSection(site) {
    const backupWrapper = document.getElementById('modal-backup-section');
    if (!backupWrapper) return;

    if (!site || !site.id) {
      backupWrapper.innerHTML = '';
      return;
    }

    const isPro = hasProOrUltimate();
    const hasAuth = Boolean(site.username && site.appPassword);
    const accentColor = getActiveAccentHex();

    const proBadgeHtml = isPro
      ? `<span class="owpd-badge owpd-badge--neutral">Pro / Ultimate</span>`
      : `<span class="owpd-badge owpd-badge--pro-accent" style="background: color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 16%, transparent); color: var(--accent, ${escapeHtml(accentColor)}); border: 1px solid color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 45%, transparent); font-weight: 600;">Pro Feature</span>`;

    backupWrapper.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.2rem;">
          <strong style="font-size: 1.45rem;">${escapeHtml(t('backupSectionTitle', 'Backups'))}</strong>
          ${proBadgeHtml}
        </div>

        <p style="margin: 0 0 1.4rem; font-size: 1.25rem; color: var(--text-muted);">
          ${escapeHtml(t('backupSectionDesc', 'Create an on-demand compressed database dump (.sql.gz) or full wp-content archive (.zip). Temporary files are automatically removed from the server after download.'))}
        </p>

        <div style="display: flex; gap: 0.8rem; flex-wrap: wrap;">
          <button
            type="button"
            id="modal-btn-backup-db"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            ▤ ${escapeHtml(t('backupDbBtn', 'Database (.sql.gz)'))}
          </button>

          <button
            type="button"
            id="modal-btn-backup-files"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            ◫ ${escapeHtml(t('backupFilesBtn', 'Files (.zip)'))}
          </button>
        </div>

        ${
          !hasAuth
            ? `<div style="margin-top: 1rem; font-size: 1.2rem; color: var(--text-muted);">
                ${escapeHtml(t('backupAuthHint', 'Enter WP Username & Application Password to start backups.'))}
              </div>`
            : ''
        }

        <div id="modal-backup-progress-wrap" style="margin-top: 1.6rem;" hidden>
          <div style="height: 0.6rem; width: 100%; background: var(--border-color); border-radius: 999px; overflow: hidden;">
            <div
              id="modal-backup-progress-bar"
              style="height: 100%; width: 0%; background: var(--accent, ${escapeHtml(accentColor)}); transition: width 0.25s ease;"
            ></div>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.8rem; margin-top: 0.65rem; font-size: 1.2rem; font-family: var(--font-mono);">
            <span id="modal-backup-status"></span>
            <span id="modal-backup-pct" style="font-weight: 600;">0%</span>
          </div>
        </div>
      </div>
    `;

    const btnDb = document.getElementById('modal-btn-backup-db');
    const btnFiles = document.getElementById('modal-btn-backup-files');
    const progressWrap = document.getElementById('modal-backup-progress-wrap');
    const progressBar = document.getElementById('modal-backup-progress-bar');
    const statusEl = document.getElementById('modal-backup-status');
    const pctEl = document.getElementById('modal-backup-pct');

    const origDbText = btnDb ? btnDb.innerHTML : '';
    const origFilesText = btnFiles ? btnFiles.innerHTML : '';

    const setButtonsDisabled = (disabled, activeType = null) => {
      if (btnDb) {
        btnDb.disabled = disabled || (isPro && !hasAuth);
        btnDb.innerHTML =
          disabled && activeType === 'db'
            ? `◷ ${escapeHtml(t('backupDbRunningBtn', 'Database running…'))}`
            : origDbText;
      }
      if (btnFiles) {
        btnFiles.disabled = disabled || (isPro && !hasAuth);
        btnFiles.innerHTML =
          disabled && activeType === 'files'
            ? `◷ ${escapeHtml(t('backupFilesRunningBtn', 'Files running…'))}`
            : origFilesText;
      }
    };

    const renderProgressState = ({ phase, percent, processed, total, loadedBytes, totalBytes, error }) => {
      progressWrap.hidden = false;
      const safePct = Math.max(0, Math.min(100, percent || 0));
      progressBar.style.width = `${safePct}%`;
      pctEl.textContent = `${safePct}%`;

      if (phase === 'error') {
        progressBar.style.background = 'var(--danger)';
        statusEl.style.color = 'var(--danger)';
        pctEl.style.color = 'var(--danger)';
        statusEl.textContent = t('backupPhaseError', 'Error: $1', [
          error || t('backupFailedToast', 'Backup failed', ['']),
        ]);
        return;
      }

      progressBar.style.background = phase === 'done' ? 'var(--success)' : `var(--accent, ${accentColor})`;
      statusEl.style.color = phase === 'done' ? 'var(--success)' : 'var(--text-main)';
      pctEl.style.color = phase === 'done' ? 'var(--success)' : 'var(--text-main)';

      if (phase === 'dumping') {
        statusEl.textContent = t(
          'backupPhaseDumping',
          'Exporting & compressing database on server…'
        );
      } else if (phase === 'scanning') {
        statusEl.textContent = t(
          'backupPhaseScanning',
          'Collecting file list under wp-content…'
        );
      } else if (phase === 'archiving') {
        statusEl.textContent = t(
          'backupPhaseArchiving',
          'Packing ZIP archive: $1 / $2 files…',
          [processed, total]
        );
      } else if (phase === 'downloading') {
        if (totalBytes > 0) {
          const dlPct = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
          statusEl.textContent = t(
            'backupPhaseDownloadingPct',
            'Downloading: $1 / $2 ($3%)…',
            [formatBytes(loadedBytes), formatBytes(totalBytes), dlPct]
          );
        } else if (loadedBytes > 0) {
          statusEl.textContent = t(
            'backupPhaseDownloadingBytes',
            'Downloading: $1 received…',
            [formatBytes(loadedBytes)]
          );
        } else {
          statusEl.textContent = t(
            'backupPhaseConnecting',
            'Connecting to server for file download…'
          );
        }
      } else if (phase === 'done') {
        statusEl.textContent =
          totalBytes > 0
            ? t(
                'backupPhaseDoneSize',
                '✓ Backup downloaded successfully ($1) and cleaned up on server.',
                [formatBytes(totalBytes)]
              )
            : t(
                'backupPhaseDone',
                '✓ Backup downloaded successfully and cleaned up on server.'
              );
      }
    };

    site._syncBackupJobUI = (job) => {
      if (!document.getElementById('modal-backup-progress-wrap')) return;
      if (!job) {
        setButtonsDisabled(false);
        return;
      }
      if (job.status === 'running') {
        setButtonsDisabled(true, job.type);
        renderProgressState(job);
      } else if (job.status === 'done') {
        setButtonsDisabled(false);
        renderProgressState({ ...job, phase: 'done', percent: 100 });
      } else if (job.status === 'error') {
        setButtonsDisabled(false);
        renderProgressState({ ...job, phase: 'error' });
      }
    };

    if (window.OWPDBackup && typeof window.OWPDBackup.getJob === 'function') {
      const existingJob = window.OWPDBackup.getJob(site.id);
      if (existingJob) {
        site._syncBackupJobUI(existingJob);
      }
    }

    const startBackup = async (type) => {
      if (!isPro) {
        promptUpgrade('Database & Files Backups', 'Pro');
        return;
      }

      if (!window.OWPDBackup) {
        showToast(
          t('backupModuleMissing', 'Backup module (js/backup.js) could not be loaded.'),
          'error'
        );
        return;
      }

      setButtonsDisabled(true, type);
      progressWrap.hidden = false;
      progressBar.style.background = `var(--accent, ${accentColor})`;
      progressBar.style.width = type === 'db' ? '25%' : '5%';
      statusEl.style.color = 'var(--text-main)';
      pctEl.style.color = 'var(--text-main)';
      pctEl.textContent = type === 'db' ? '25%' : '5%';
      statusEl.textContent =
        type === 'db'
          ? t('backupStartDb', 'Creating database dump (.sql.gz) on server…')
          : t('backupStartFiles', 'Scanning filesystem under wp-content…');

      try {
        if (type === 'db') {
          await window.OWPDBackup.runDatabaseBackup(site, renderProgressState);
          showToast(
            t('backupDbSuccessToast', 'Database backup (.sql.gz) completed.'),
            'success'
          );
        } else {
          await window.OWPDBackup.runFilesBackup(site, renderProgressState);
          showToast(
            t('backupFilesSuccessToast', 'Files backup (.zip) completed.'),
            'success'
          );
        }
      } catch (err) {
        if (err.message !== 'BACKUP_ALREADY_RUNNING') {
          renderProgressState({ phase: 'error', percent: 0, error: err.message });
          showToast(
            t('backupFailedToast', 'Backup failed: $1', [err.message]),
            'error'
          );
        }
      } finally {
        setButtonsDisabled(false);
      }
    };

    if (btnDb) btnDb.addEventListener('click', () => startBackup('db'));
    if (btnFiles) btnFiles.addEventListener('click', () => startBackup('files'));
  }

  // ---------------------------------------------------------------------------
  // Settings Controls
  // ---------------------------------------------------------------------------

  function bindSettingsControls() {
    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.prefs.themeMode = btn.dataset.themeChoice;
        await storageSet({ [STORAGE_KEYS.THEME_MODE]: state.prefs.themeMode });
        syncThemeAndAccentUI();
      });
    });

    const accentGrid = document.getElementById('settings-accent-grid');
    if (accentGrid) {
      accentGrid.addEventListener('click', async (e) => {
        const swatch = e.target.closest('[data-accent]');
        if (!swatch) return;

        state.prefs.accentColor = swatch.dataset.accent;
        await storageSet({ [STORAGE_KEYS.ACCENT_COLOR]: state.prefs.accentColor });
        syncThemeAndAccentUI();
      });
    }

    const notifyOffline = document.getElementById('setting-notify-offline');
    if (notifyOffline) {
      notifyOffline.checked = Boolean(state.prefs.notifyOffline);
      notifyOffline.addEventListener('change', async (e) => {
        state.prefs.notifyOffline = e.target.checked;
        await storageSet({ [STORAGE_KEYS.NOTIFY_OFFLINE]: state.prefs.notifyOffline });
      });
    }

    const notifyUpdates = document.getElementById('setting-notify-updates');
    if (notifyUpdates) {
      notifyUpdates.checked = Boolean(state.prefs.notifyUpdates);
      notifyUpdates.addEventListener('change', async (e) => {
        state.prefs.notifyUpdates = e.target.checked;
        await storageSet({ [STORAGE_KEYS.NOTIFY_UPDATES]: state.prefs.notifyUpdates });
      });
    }

    const testNotifyBtn = document.getElementById('btn-test-notification');
    if (testNotifyBtn) {
      testNotifyBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'SEND_TEST_NOTIFICATION' });
        showToast(t('testNotificationSent', 'Test notification sent.'), 'info');
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Export / Import JSON (Merge-Erhalt bestehender Passwörter & Limit-Warnung)
  // ---------------------------------------------------------------------------

  function sanitizeImportedSite(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;

    let parsedUrl;
    try {
      parsedUrl = validateAndNormalizeSiteUrl(raw.url);
    } catch (_) {
      return null;
    }

    const cleanUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
    const safeId =
      typeof raw.id === 'string' && /^site-[a-zA-Z0-9_-]{4,32}$/.test(raw.id)
        ? raw.id
        : `site-${Date.now().toString(36)}-${idx}`;

    return {
      id: safeId,
      name: String(raw.name || cleanUrl).slice(0, 120),
      category: String(raw.category || '').slice(0, 80),
      url: cleanUrl,
      username: String(raw.username || '').slice(0, 120),
      appPassword: '',
      notes: String(raw.notes || '').slice(0, 2000),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Date.now(),
    };
  }

  function bindJsonExportImportControls() {
    const exportBtn = document.getElementById('db-export-btn');
    const importInput = document.getElementById('db-import-input');

    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        const sanitizedSites = state.sites.map((s) => ({
          id: s.id,
          name: s.name,
          category: s.category || '',
          url: s.url,
          username: s.username || '',
          notes: s.notes || '',
          createdAt: s.createdAt || Date.now(),
          updatedAt: s.updatedAt || Date.now(),
        }));

        const payload = {
          version: '1.1.0',
          exportedAt: new Date().toISOString(),
          credentialsStripped: true,
          sites: sanitizedSites,
          prefs: state.prefs,
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `owpd-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Export erstellt (Application Passwords aus Sicherheitsgründen entfernt).', 'info');
      });
    }

    if (importInput) {
      importInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
          const parsed = JSON.parse(await file.text());
          const rawList = Array.isArray(parsed) ? parsed : parsed?.sites;
          if (!Array.isArray(rawList)) {
            throw new Error(t('invalidFormat', 'Invalid JSON format'));
          }

          const allValidSites = rawList
            .map((item, idx) => sanitizeImportedSite(item, idx))
            .filter(Boolean);

          const maxAllowed = getMaxSites();
          const skippedCount = Math.max(0, allValidSites.length - maxAllowed);
          const boundedSites = allValidSites.slice(0, maxAllowed);

          // Bestehende Sites per ID oder normalisierter URL abgleichen, um appPassword & Live-Status zu erhalten
          const latestData = await storageGet([STORAGE_KEYS.SITES]);
          const existingList = Array.isArray(latestData[STORAGE_KEYS.SITES])
            ? latestData[STORAGE_KEYS.SITES]
            : state.sites;

          const byId = new Map(existingList.map((s) => [s.id, s]));
          const byUrl = new Map(
            existingList.map((s) => [String(s.url || '').replace(/\/+$/, '').toLowerCase(), s])
          );

          const mergedSites = boundedSites.map((imp) => {
            const urlKey = imp.url.replace(/\/+$/, '').toLowerCase();
            const match = byId.get(imp.id) || byUrl.get(urlKey) || null;
            if (!match) {
              return imp;
            }
            const keepPassword =
              match.appPassword &&
              (!imp.username || !match.username || imp.username === match.username);

            return {
              ...match,
              ...imp,
              id: match.id || imp.id,
              username: imp.username || match.username || '',
              appPassword: keepPassword ? match.appPassword : '',
              createdAt: match.createdAt || imp.createdAt,
              updatedAt: Date.now(),
            };
          });

          // Berechtigungen für nicht mehr enthaltene Origins aufräumen
          for (const oldSite of existingList) {
            if (oldSite && oldSite.url) {
              await removeUnusedOriginPermission(oldSite.url, mergedSites);
            }
          }

          state.sites = mergedSites;

          if (parsed && !Array.isArray(parsed) && parsed.prefs && typeof parsed.prefs === 'object') {
            const allowedThemes = ['system', 'light', 'dark'];
            state.prefs = {
              themeMode: allowedThemes.includes(parsed.prefs.themeMode)
                ? parsed.prefs.themeMode
                : DEFAULT_PREFS.themeMode,
              accentColor:
                typeof parsed.prefs.accentColor === 'string' && /^[a-z0-9-]+$/.test(parsed.prefs.accentColor)
                  ? parsed.prefs.accentColor
                  : DEFAULT_PREFS.accentColor,
              notifyOffline:
                parsed.prefs.notifyOffline !== undefined
                  ? Boolean(parsed.prefs.notifyOffline)
                  : DEFAULT_PREFS.notifyOffline,
              notifyUpdates:
                parsed.prefs.notifyUpdates !== undefined
                  ? Boolean(parsed.prefs.notifyUpdates)
                  : DEFAULT_PREFS.notifyUpdates,
            };
          }

          await storageSet({
            [STORAGE_KEYS.SITES]: state.sites,
            [STORAGE_KEYS.THEME_MODE]: state.prefs.themeMode,
            [STORAGE_KEYS.ACCENT_COLOR]: state.prefs.accentColor,
            [STORAGE_KEYS.NOTIFY_OFFLINE]: state.prefs.notifyOffline,
            [STORAGE_KEYS.NOTIFY_UPDATES]: state.prefs.notifyUpdates,
          });

          syncThemeAndAccentUI();
          renderStats();
          renderGrid();

          const missingOrigins = await getMissingOriginPatterns(state.sites);
          renderPermissionPromptBanner(missingOrigins);

          if (skippedCount > 0) {
            showToast(
              t(
                'importLimitWarning',
                'Warnung: $1 von $2 Installationen importiert ($3 wegen Plan-Limit von $4 ausgelassen).',
                [state.sites.length, allValidSites.length, skippedCount, maxAllowed]
              ),
              'warning'
            );
          } else {
            showToast(
              t('importSuccess', '$1 installations imported.', [state.sites.length]),
              'success'
            );
          }

          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        } catch (err) {
          showToast(
            t('importFailed', 'Import failed: $1', [err.message || 'Invalid JSON']),
            'error'
          );
        } finally {
          importInput.value = '';
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering: Stats (#db-stats) & Master Cards (#db-grid)
  // ---------------------------------------------------------------------------

  function getTotalUpdatesCount(site) {
    if (typeof site.updatesCount === 'number') return site.updatesCount;
    return (
      (site.pluginsCount || 0) +
      (site.themesCount || 0) +
      (site.translationsCount || 0) +
      (site.coreUpdate ? 1 : 0)
    );
  }

  function getSiteVulnCount(site) {
    return site.security?.counts?.total || 0;
  }

  function renderStatusBadge(site) {
    if (site.status === 'online') {
      return `<span class="owpd-badge owpd-badge--online"><span class="owpd-dot"></span>${escapeHtml(t('statusOnline', 'Online'))}</span>`;
    }
    if (site.status === 'auth_error') {
      return `<span class="owpd-badge owpd-badge--auth_error"><span class="owpd-dot"></span>${escapeHtml(t('statusAuthError', 'Auth Error'))}</span>`;
    }
    if (site.status === 'offline' || site.status === 'error') {
      return `<span class="owpd-badge owpd-badge--offline"><span class="owpd-dot"></span>${escapeHtml(t('statusOffline', 'Offline'))}</span>`;
    }
    return `<span class="owpd-badge owpd-badge--neutral"><span class="owpd-dot"></span>${escapeHtml(t('statusUnchecked', 'Unchecked'))}</span>`;
  }

  function renderSecurityMetaBadge(site) {
    if (!site.companionActive) return '';

    if (!hasProOrUltimate()) {
      return `<button type="button" class="owpd-badge owpd-badge--pro-locked" data-action="upsell-security" title="${escapeHtml(t('securityAuditTitle', 'Security Audit'))}">⛨ Security · PRO</button>`;
    }

    if (!site.security || !site.security.counts) return '';

    const total = Number(site.security.counts.total) || 0;
    const critical = Number(site.security.counts.critical) || 0;
    const high = Number(site.security.counts.high) || 0;

    if (total === 0) {
      return `<button type="button" class="owpd-badge owpd-badge--online" style="border:none;cursor:pointer;" data-open-security="${escapeHtml(site.id)}">⛨ 0 Vulns</button>`;
    }

    const isSevere = critical > 0 || high > 0;
    const badgeClass = isSevere ? 'owpd-badge--danger' : 'owpd-badge--updates';
    const label =
      critical > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${critical} Crit`
        : high > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${high} High`
        : `${total} Vuln${total === 1 ? '' : 's'}`;

    return `<button type="button" class="owpd-badge ${badgeClass}" style="border:none;cursor:pointer;" data-open-security="${escapeHtml(site.id)}">⚠ ${escapeHtml(label)}</button>`;
  }

  function renderStats() {
    const statsEl = document.getElementById('db-stats');
    if (!statsEl) return;

    const total = state.sites.length;
    const maxSites = getMaxSites();
    const maxLabel = maxSites >= 9999 ? '∞' : maxSites;
    const withUpdates = state.sites.filter((s) => getTotalUpdatesCount(s) > 0).length;
    const offline = state.sites.filter(
      (s) => s.status === 'offline' || s.status === 'error' || s.status === 'auth_error'
    ).length;

    const isPro = hasProOrUltimate();
    const totalVulns = isPro
      ? state.sites.reduce((sum, s) => sum + getSiteVulnCount(s), 0)
      : 'PRO';

    statsEl.innerHTML = `
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('statTotal', 'Total Installations'))} (${escapeHtml(getLicenseState().plan_label)})</div>
        <div class="db-stat-card__value">${total} / ${maxLabel}</div>
      </div>
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('statUpdates', 'Pending Updates'))}</div>
        <div class="db-stat-card__value">${withUpdates}</div>
      </div>
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('navOffline', 'Offline / Errors'))}</div>
        <div class="db-stat-card__value">${offline}</div>
      </div>
      <div class="db-stat-card" style="cursor:pointer;" id="db-stat-vulns-card">
        <div class="db-stat-card__label">${escapeHtml(t('statVulnerabilities', 'Security Alerts'))}</div>
        <div class="db-stat-card__value">${totalVulns}</div>
      </div>
    `;

    document.getElementById('db-stat-vulns-card')?.addEventListener('click', () => {
      if (!isPro) {
        promptUpgrade(t('securityAuditTitle', 'Security & Vulnerabilities'), 'Pro');
      } else {
        switchView('vulnerable');
      }
    });
  }

  function renderGrid() {
    const grid = document.getElementById('db-grid');
    if (!grid) return;

    const filtered = state.sites.filter((site) => {
      const updatesCount = getTotalUpdatesCount(site);
      const vulnCount = getSiteVulnCount(site);
      const isOffline =
        site.status === 'offline' || site.status === 'error' || site.status === 'auth_error';

      if (state.filter === 'updates' && !(updatesCount > 0)) return false;
      if (state.filter === 'vulnerable' && !(vulnCount > 0)) return false;
      if (state.filter === 'offline' && !isOffline) return false;

      if (state.searchQuery) {
        const hay = `${site.name} ${site.url} ${site.category || ''} ${site.notes || ''}`.toLowerCase();
        if (!hay.includes(state.searchQuery)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;opacity:0.7;padding:2rem 0;">${escapeHtml(t('noMatchingSites', 'No matching installations found.'))}</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((site) => {
        const cleanUrl = site.url.replace(/\/$/, '');
        const safeCleanHref = sanitizeSafeHref(`${cleanUrl}/`);
        const safeAdminHref = sanitizeSafeHref(`${cleanUrl}/wp-admin/`);
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const updatesTotal = getTotalUpdatesCount(site);

        const wpBadge = site.wpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
          : '';
        const phpBadge = site.phpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
          : '';
        const updateBadge =
          updatesTotal > 0
            ? `<span class="owpd-badge owpd-badge--updates">${
                updatesTotal === 1
                  ? escapeHtml(t('updateSingle', '1 Update'))
                  : escapeHtml(t('updatePlural', '$1 Updates', [updatesTotal]))
              }</span>`
            : site.companionActive
            ? `<span class="owpd-badge owpd-badge--online">${escapeHtml(t('upToDate', 'Up to date'))}</span>`
            : '';

        const securityBadge = renderSecurityMetaBadge(site);

        return `
          <article class="db-card owpd-master-card" data-id="${escapeHtml(site.id)}">
            <div class="owpd-master-card__top">
              <div>
                <h3 class="owpd-master-card__name">${escapeHtml(site.name)}</h3>
                <a href="${escapeHtml(safeCleanHref)}" target="_blank" rel="noopener" class="owpd-master-card__url">
                  ${escapeHtml(cleanUrl.replace(/^https?:\/\//, ''))}
                </a>
              </div>
              ${renderStatusBadge(site)}
            </div>

            <div class="owpd-master-card__meta">
              ${wpBadge}
              ${phpBadge}
              ${updateBadge}
              ${securityBadge}
            </div>

            <div class="owpd-master-card__actions">
              ${
                hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                  : `<a href="${escapeHtml(safeAdminHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm owpd-btn--login">${escapeHtml(t('adminShort', 'Admin'))}</a>`
              }
              <button type="button" class="owpd-btn owpd-btn--sm" data-open-details="${escapeHtml(site.id)}">${escapeHtml(t('detailsArrow', 'Details →'))}</button>
            </div>
          </article>
        `;
      })
      .join('');
  }
})();

```


---
## File: `extension/js/filemanager.js`
```js
/**
 * OWPD File Manager & Code Editor Controller (Pro / Ultimate)
 * Lightweight Syntax Highlighting for PHP, JS, CSS, JSON
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const HIGHLIGHT_MAX_CHARS = 150000; // 150 KB Limit für Live-Regex-Highlighting
  const HIGHLIGHT_DEBOUNCE_MS = 120;

  function t(key, fallback = '', substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];

    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }

    let out = fallback || key;
    subs.forEach((val, idx) => {
      out = out.replace(`$${idx + 1}`, val);
    });
    return out;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }

  // ---------------------------------------------------------------------------
  // Lightweight Syntax Highlighter (PHP, JS, CSS, JSON)
  // ---------------------------------------------------------------------------

  function detectLanguage(filePath) {
    const ext = String(filePath || '')
      .split('.')
      .pop()
      .toLowerCase();
    if (ext === 'php' || ext === 'phtml') return 'php';
    if (ext === 'js' || ext === 'mjs' || ext === 'jsx' || ext === 'ts') return 'js';
    if (ext === 'css' || ext === 'scss' || ext === 'less') return 'css';
    if (ext === 'json') return 'json';
    return 'plain';
  }

  function highlightWithTokens(code, regex, classifyMatch) {
    let out = '';
    let lastIndex = 0;
    let match;
    regex.lastIndex = 0;

    while ((match = regex.exec(code)) !== null) {
      if (match.index > lastIndex) {
        out += escapeHtml(code.slice(lastIndex, match.index));
      }
      const tokenText = match[0];
      const cls = classifyMatch(match);
      out += cls
        ? `<span class="owpd-tok-${cls}">${escapeHtml(tokenText)}</span>`
        : escapeHtml(tokenText);
      lastIndex = match.index + tokenText.length;
      if (tokenText.length === 0) regex.lastIndex++;
    }

    if (lastIndex < code.length) {
      out += escapeHtml(code.slice(lastIndex));
    }
    return out;
  }

  function highlightPhp(code) {
    const regex =
      /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*)|(<\?(?:php|=)?|\?>)|("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(\$[a-zA-Z_\x80-\xff][a-zA-Z0-9_\x80-\xff]*)|\b(abstract|and|array|as|break|callable|case|catch|class|clone|const|continue|declare|default|die|do|echo|else|elseif|empty|enddeclare|endfor|endforeach|endif|endswitch|endwhile|eval|exit|extends|final|finally|fn|for|foreach|function|global|goto|if|implements|include|include_once|instanceof|insteadof|interface|isset|list|match|namespace|new|or|print|private|protected|public|readonly|require|require_once|return|static|switch|throw|trait|try|unset|use|var|while|xor|yield|true|false|null|TRUE|FALSE|NULL)\b|\b(\d+(?:\.\d+)?)\b|\b([a-zA-Z_\x80-\xff][a-zA-Z0-9_\x80-\xff]*)(?=\s*\()/g;

    return highlightWithTokens(code, regex, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'tag';
      if (m[3]) return 'string';
      if (m[4]) return 'variable';
      if (m[5]) return 'keyword';
      if (m[6]) return 'number';
      if (m[7]) return 'function';
      return '';
    });
  }

  function highlightJs(code) {
    const regex =
      /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|\b(async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|export|extends|finally|for|from|function|if|import|in|instanceof|let|new|of|return|static|super|switch|this|throw|try|typeof|var|void|while|with|yield|true|false|null|undefined|NaN|Infinity)\b|\b(\d+(?:\.\d+)?)\b|\b([a-zA-Z_$][\w$]*)(?=\s*\()/g;

    return highlightWithTokens(code, regex, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'keyword';
      if (m[4]) return 'number';
      if (m[5]) return 'function';
      return '';
    });
  }

  function highlightCss(code) {
    const regex =
      /(\/\*[\s\S]*?\*\/)|("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(@[a-zA-Z-]+)|(--[a-zA-Z0-9_-]+)|([a-zA-Z-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg|fr)?\b)|(!important\b)/g;

    return highlightWithTokens(code, regex, (m) => {
      if (m[1]) return 'comment';
      if (m[2]) return 'string';
      if (m[3]) return 'keyword';
      if (m[4]) return 'variable';
      if (m[5]) return 'property';
      if (m[6]) return 'number';
      if (m[7]) return 'tag';
      return '';
    });
  }

  function highlightJson(code) {
    const regex =
      /("(?:\\[\s\S]|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

    return highlightWithTokens(code, regex, (m) => {
      if (m[1] && m[2]) return 'property';
      if (m[1]) return 'string';
      if (m[3]) return 'keyword';
      if (m[4]) return 'number';
      return '';
    });
  }

  function highlightCode(code, lang) {
    const normalized = String(code ?? '').replace(/\r\n/g, '\n');
    let html = '';

    if (normalized.length > HIGHLIGHT_MAX_CHARS || lang === 'plain') {
      html = escapeHtml(normalized);
    } else if (lang === 'php') {
      html = highlightPhp(normalized);
    } else if (lang === 'js') {
      html = highlightJs(normalized);
    } else if (lang === 'css') {
      html = highlightCss(normalized);
    } else if (lang === 'json') {
      html = highlightJson(normalized);
    } else {
      html = escapeHtml(normalized);
    }

    if (normalized.endsWith('\n')) {
      html += '\n ';
    }
    return html;
  }

  // ---------------------------------------------------------------------------
  // REST API Helper
  // ---------------------------------------------------------------------------

  function buildAuthHeaders(site, extra = {}) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    return {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`,
      ...extra,
    };
  }

  async function apiRequest(site, endpoint, options = {}) {
    const baseUrl = site.url.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/wp-json/owpd/v1/${endpoint}`, {
      ...options,
      headers: buildAuthHeaders(site, options.headers || {}),
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || (data && data.ok === false)) {
      const err = new Error(data?.message || `HTTP ${res.status}`);
      err.code = data?.code || `http_${res.status}`;
      err.status = res.status;
      throw err;
    }

    return data || { ok: true };
  }

  // ---------------------------------------------------------------------------
  // UI Renderer (Fullscreen Detail Tab)
  // ---------------------------------------------------------------------------

  function renderSection(site, helpers = {}) {
    const { isPro = false, accentColor = '#e8501f', promptUpgrade, showToast } = helpers;

    const wrapper = document.getElementById('modal-filemanager-section');
    if (!wrapper) return;

    if (!site || !site.id) {
      wrapper.innerHTML = '';
      return;
    }

    const hasAuth = Boolean(site.username && site.appPassword);

    if (!isPro) {
      wrapper.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem; gap: 0.8rem;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('fmTitle', 'File Manager & Code Editor'))}</strong>
            <span class="owpd-badge" style="background: color-mix(in srgb, var(--accent, ${accentColor}) 16%, transparent); color: var(--accent, ${accentColor}); border: 1px solid color-mix(in srgb, var(--accent, ${accentColor}) 45%, transparent); font-weight: 600;">Pro Feature</span>
          </div>
          <p style="margin: 0 0 1.4rem; font-size: 1.3rem; color: var(--text-muted);">
            ${escapeHtml(t('fmProTeaserDesc', 'Browse WordPress files and edit PHP, JS, CSS, or JSON directly with automatic PHP syntax checks and auto-rollback protection.'))}
          </p>
          <div>
            <button type="button" id="modal-btn-unlock-fm" class="owpd-btn owpd-btn--sm owpd-btn--primary">
              ${escapeHtml(t('fmUnlockBtn', 'Unlock File Manager'))}
            </button>
          </div>
        </div>
      `;

      document.getElementById('modal-btn-unlock-fm')?.addEventListener('click', () => {
        if (typeof promptUpgrade === 'function') {
          promptUpgrade(t('fmTitle', 'File Manager & Code Editor'), 'Pro');
        }
      });
      return;
    }

    const fmState = {
      currentPath: 'wp-content',
      items: [],
      openFile: null,
      confirmedCriticalPaths: new Set(),
      lastRenderedLineCount: 0,
      highlightTimer: null,
    };

    wrapper.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.8rem; margin-bottom: 1.2rem;">
          <div style="display: flex; align-items: center; gap: 0.8rem;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('fmTitle', 'File Manager & Code Editor'))}</strong>
            <span class="owpd-badge owpd-badge--neutral">Auto-Rollback</span>
          </div>
          <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="" ${!hasAuth ? 'disabled' : ''}>/</button>
            <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content" ${!hasAuth ? 'disabled' : ''}>wp-content</button>
            <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content/themes" ${!hasAuth ? 'disabled' : ''}>themes</button>
            <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content/plugins" ${!hasAuth ? 'disabled' : ''}>plugins</button>
            <span id="fm-breadcrumb" style="font-family: var(--font-mono); font-size: 1.2rem; color: var(--text-muted); margin: 0 0.4rem;">/wp-content</span>
            <button type="button" id="fm-refresh-dir" class="owpd-btn owpd-btn--sm" ${!hasAuth ? 'disabled' : ''}>↻</button>
          </div>
        </div>

        ${
          !hasAuth
            ? `<div style="font-size: 1.25rem; color: var(--text-muted);">
                 ${escapeHtml(t('fmAuthHint', 'Enter WP Username & Application Password to browse and edit files.'))}
               </div>`
            : `
          <div class="owpd-fm-split">
            <div class="owpd-fm-tree" id="fm-tree-list"></div>

            <div class="owpd-fm-editor-pane">
              <div class="owpd-fm-editor-bar">
                <div style="display: flex; align-items: center; gap: 0.6rem; min-width: 0;">
                  <span id="fm-active-file" style="font-family: var(--font-mono); font-size: 1.2rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    ${escapeHtml(t('fmNoFileSelected', 'Select a file from the left tree…'))}
                  </span>
                  <span id="fm-lang-badge" class="owpd-badge owpd-badge--neutral" style="display: none;">TEXT</span>
                  <span id="fm-critical-badge" class="owpd-badge owpd-badge--danger" style="display: none;">
                    ${escapeHtml(t('fmCriticalBadge', 'Critical File'))}
                  </span>
                  <span id="fm-dirty-dot" style="display: none; color: var(--accent, ${accentColor}); font-weight: 700;">●</span>
                </div>

                <div style="display: flex; align-items: center; gap: 0.6rem;">
                  <button type="button" id="fm-rollback-btn" class="owpd-btn owpd-btn--sm" style="display: none;">
                    ↺ ${escapeHtml(t('fmRollbackBtn', 'Rollback'))}
                  </button>
                  <button type="button" id="fm-save-btn" class="owpd-btn owpd-btn--sm owpd-btn--primary" disabled>
                    ${escapeHtml(t('fmSaveBtn', 'Save File'))}
                  </button>
                </div>
              </div>

              <div class="owpd-fm-code-wrap">
                <pre id="fm-gutter" class="owpd-fm-gutter" aria-hidden="true">1</pre>
                <div class="owpd-fm-stage">
                  <pre id="fm-highlight" class="owpd-fm-highlight" aria-hidden="true"><code id="fm-highlight-code"></code></pre>
                  <textarea
                    id="fm-textarea"
                    class="owpd-fm-textarea"
                    wrap="off"
                    spellcheck="false"
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="off"
                    disabled
                    placeholder="${escapeHtml(t('fmEditorPlaceholder', 'Select an editable file (.php, .js, .css, .json, .html, .log, .htaccess) to view or edit…'))}"
                  ></textarea>
                </div>
              </div>

              <div id="fm-status-bar" style="padding: 0.6rem 1rem; border-top: 1px solid var(--border-color); font-size: 1.15rem; font-family: var(--font-mono); color: var(--text-muted); display: flex; justify-content: space-between; gap: 0.8rem;">
                <span id="fm-status-msg">${escapeHtml(t('fmReadyStatus', 'PHP syntax check & auto-rollback active.'))}</span>
                <span id="fm-file-meta">–</span>
              </div>
            </div>
          </div>`
        }
      </div>
    `;

    if (!hasAuth) return;

    const treeList = document.getElementById('fm-tree-list');
    const breadcrumb = document.getElementById('fm-breadcrumb');
    const refreshDirBtn = document.getElementById('fm-refresh-dir');
    const activeFileEl = document.getElementById('fm-active-file');
    const langBadge = document.getElementById('fm-lang-badge');
    const criticalBadge = document.getElementById('fm-critical-badge');
    const dirtyDot = document.getElementById('fm-dirty-dot');
    const rollbackBtn = document.getElementById('fm-rollback-btn');
    const saveBtn = document.getElementById('fm-save-btn');
    const textarea = document.getElementById('fm-textarea');
    const highlightPre = document.getElementById('fm-highlight');
    const highlightCodeEl = document.getElementById('fm-highlight-code');
    const gutter = document.getElementById('fm-gutter');
    const statusMsg = document.getElementById('fm-status-msg');
    const fileMeta = document.getElementById('fm-file-meta');

    function syncScroll() {
      gutter.scrollTop = textarea.scrollTop;
      highlightPre.scrollTop = textarea.scrollTop;
      highlightPre.scrollLeft = textarea.scrollLeft;
    }

    function renderEditorContentImmediate() {
      const val = textarea.value;
      const lineCount = Math.max(1, (val.match(/\n/g) || []).length + 1);
      if (lineCount !== fmState.lastRenderedLineCount) {
        const lines = new Array(lineCount);
        for (let i = 0; i < lineCount; i++) {
          lines[i] = i + 1;
        }
        gutter.textContent = lines.join('\n');
        fmState.lastRenderedLineCount = lineCount;
      }

      const lang = fmState.openFile ? fmState.openFile.lang : 'plain';
      highlightCodeEl.innerHTML = highlightCode(val, lang);
      requestAnimationFrame(syncScroll);
    }

    function updateEditorView(immediate = false) {
      if (fmState.highlightTimer) {
        clearTimeout(fmState.highlightTimer);
        fmState.highlightTimer = null;
      }

      if (immediate) {
        renderEditorContentImmediate();
        return;
      }

      // Sofort unhighlighted Text + Scroll synchronisieren, damit kein visueller Versatz beim Tippen entsteht
      const val = textarea.value;
      if (val.length > HIGHLIGHT_MAX_CHARS) {
        renderEditorContentImmediate();
        return;
      }

      fmState.highlightTimer = setTimeout(() => {
        renderEditorContentImmediate();
      }, HIGHLIGHT_DEBOUNCE_MS);
    }

    function updateDirtyState() {
      if (!fmState.openFile) {
        dirtyDot.style.display = 'none';
        saveBtn.disabled = true;
        return;
      }
      const isDirty = textarea.value !== fmState.openFile.originalContent;
      dirtyDot.style.display = isDirty ? 'inline' : 'none';
      saveBtn.disabled = !isDirty || !fmState.openFile.writable;
    }

    function setStatus(text, tone = 'muted') {
      statusMsg.textContent = text;
      statusMsg.style.color =
        tone === 'error'
          ? 'var(--danger)'
          : tone === 'success'
          ? 'var(--success)'
          : 'var(--text-muted)';
    }

    function confirmDiscardChanges() {
      if (!fmState.openFile) return true;
      if (textarea.value === fmState.openFile.originalContent) return true;
      return confirm(
        t('fmDiscardChangesConfirm', 'You have unsaved changes. Discard changes and switch file?')
      );
    }

    async function loadDirectory(dirPath) {
      fmState.currentPath = dirPath;
      breadcrumb.textContent = `/${dirPath}`;
      treeList.innerHTML = `<div style="padding: 1rem; font-size: 1.2rem; color: var(--text-muted);">${escapeHtml(t('fmLoadingDir', 'Loading directory…'))}</div>`;

      try {
        const res = await apiRequest(site, `files/list?path=${encodeURIComponent(dirPath)}`);
        fmState.items = Array.isArray(res.items) ? res.items : [];
        fmState.currentPath = res.path ?? dirPath;
        breadcrumb.textContent = `/${fmState.currentPath}`;
        renderTree();
      } catch (err) {
        treeList.innerHTML = `<div style="padding: 1rem; font-size: 1.2rem; color: var(--danger);">${escapeHtml(err.message)}</div>`;
      }
    }

    function renderTree() {
      const parts = fmState.currentPath ? fmState.currentPath.split('/') : [];
      const upHtml =
        parts.length > 0
          ? `<button type="button" class="owpd-fm-item owpd-fm-item--dir" data-fm-up="1">
               <span>↰ ..</span>
               <span class="owpd-fm-item__meta">UP</span>
             </button>`
          : '';

      if (fmState.items.length === 0) {
        treeList.innerHTML = `${upHtml}<div style="padding: 1rem; font-size: 1.2rem; color: var(--text-muted);">${escapeHtml(t('fmEmptyDir', 'Directory is empty.'))}</div>`;
        return;
      }

      const rows = fmState.items
        .map((item) => {
          const isSelected = fmState.openFile && fmState.openFile.path === item.path;
          if (item.type === 'dir') {
            return `
              <button type="button" class="owpd-fm-item owpd-fm-item--dir" data-fm-dir="${escapeHtml(item.path)}">
                <span>▸ ${escapeHtml(item.name)}</span>
                <span class="owpd-fm-item__meta">DIR</span>
              </button>
            `;
          }

          const warnIcon = item.critical ? '⚠ ' : '';
          const disabledAttr = item.editable ? '' : 'disabled';
          return `
            <button
              type="button"
              class="owpd-fm-item ${isSelected ? 'is-active' : ''}"
              data-fm-file="${escapeHtml(item.path)}"
              ${disabledAttr}
              title="${escapeHtml(item.path)}"
            >
              <span>${warnIcon}${escapeHtml(item.name)}</span>
              <span class="owpd-fm-item__meta">${escapeHtml(formatBytes(item.size))}</span>
            </button>
          `;
        })
        .join('');

      treeList.innerHTML = upHtml + rows;
    }

    async function openFile(filePath) {
      if (!confirmDiscardChanges()) return;

      setStatus(t('fmLoadingFile', 'Loading file…'));
      try {
        const res = await apiRequest(site, `files/read?path=${encodeURIComponent(filePath)}`);
        const isCritical = Boolean(res.critical);
        const lang = detectLanguage(res.path);
        const cleanContent = String(res.content ?? '').replace(/\r\n/g, '\n');

        fmState.openFile = {
          path: res.path,
          name: res.name,
          lang,
          content: cleanContent,
          originalContent: cleanContent,
          critical: isCritical,
          writable: Boolean(res.writable),
          hasBackup: false,
        };
        fmState.lastRenderedLineCount = 0;

        activeFileEl.textContent = res.path;
        langBadge.textContent = lang.toUpperCase();
        langBadge.style.display = 'inline-flex';
        criticalBadge.style.display = isCritical ? 'inline-flex' : 'none';
        rollbackBtn.style.display = 'none';
        textarea.disabled = !res.writable;
        textarea.value = cleanContent;
        textarea.scrollTop = 0;
        textarea.scrollLeft = 0;
        updateEditorView(true);
        updateDirtyState();
        renderTree();

        const isLarge = cleanContent.length > HIGHLIGHT_MAX_CHARS;
        fileMeta.textContent = `${formatBytes(res.size)}${res.writable ? '' : ' · Read-only'}${isLarge ? ' · Plain mode' : ''}`;
        setStatus(
          isCritical
            ? t('fmCriticalLoadedHint', 'Critical file: confirmation required before saving.')
            : t('fmReadyStatus', 'PHP syntax check & auto-rollback active.')
        );
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      }
    }

    async function verifySiteHealthAfterPhpSave(filePath) {
      try {
        await apiRequest(site, 'files/health');
        return true;
      } catch {
        setStatus(
          t('fmFatalDetectedRollback', 'PHP error detected! Triggering automatic rollback…'),
          'error'
        );
        try {
          const rb = await apiRequest(site, 'files/rollback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: filePath }),
          });
          if (fmState.openFile && fmState.openFile.path === filePath) {
            const cleanRb = String(rb.content ?? '').replace(/\r\n/g, '\n');
            fmState.openFile.originalContent = cleanRb;
            fmState.lastRenderedLineCount = 0;
            textarea.value = cleanRb;
            updateEditorView(true);
            updateDirtyState();
          }
          setStatus(
            t('fmAutoRollbackDone', 'Auto-rollback restored previous working version.'),
            'error'
          );
          if (typeof showToast === 'function') {
            showToast(
              t('fmAutoRollbackDone', 'Auto-rollback restored previous working version.'),
              'error'
            );
          }
        } catch {
          setStatus(
            t('fmAutoRollbackServerHandled', 'Server shutdown handler triggered rollback.'),
            'error'
          );
        }
        return false;
      }
    }

    async function saveCurrentFile() {
      if (!fmState.openFile || saveBtn.disabled) return;

      const targetPath = fmState.openFile.path;
      const isCritical = fmState.openFile.critical;

      if (isCritical && !fmState.confirmedCriticalPaths.has(targetPath)) {
        const warningText = t(
          'fmCriticalConfirmDialog',
          'SECURITY WARNING: "$1" is a critical WordPress system file. Incorrect changes can break your entire site. Do you really want to unlock and save changes to this file?',
          [targetPath]
        );
        if (!confirm(warningText)) {
          return;
        }
        fmState.confirmedCriticalPaths.add(targetPath);
      }

      saveBtn.disabled = true;
      const origLabel = saveBtn.textContent;
      saveBtn.textContent = t('fmSavingBtn', 'Saving…');
      setStatus(t('fmSavingStatus', 'Checking syntax & saving file…'));

      try {
        const res = await apiRequest(site, 'files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: targetPath,
            content: textarea.value,
            confirmCritical: true,
          }),
        });

        fmState.openFile.originalContent = textarea.value;
        fmState.openFile.hasBackup = Boolean(res.hasBackup);
        rollbackBtn.style.display = res.hasBackup ? 'inline-flex' : 'none';
        fileMeta.textContent = formatBytes(res.size);
        updateDirtyState();

        if (targetPath.toLowerCase().endsWith('.php')) {
          setStatus(t('fmVerifyingPhpStatus', 'Verifying WordPress health after PHP save…'));
          const healthy = await verifySiteHealthAfterPhpSave(targetPath);
          if (!healthy) {
            return;
          }
        }

        const savedMsg = res.lintChecked
          ? t('fmSavedWithLint', '✓ Saved (PHP syntax verified & backup created).')
          : t('fmSavedSuccess', '✓ File saved & safety backup created.');
        setStatus(savedMsg, 'success');
        if (typeof showToast === 'function') {
          showToast(savedMsg, 'success');
        }
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      } finally {
        saveBtn.textContent = origLabel;
        updateDirtyState();
      }
    }

    async function rollbackCurrentFile() {
      if (!fmState.openFile) return;
      if (!confirm(t('fmRollbackConfirm', 'Restore previous version of this file?'))) {
        return;
      }

      rollbackBtn.disabled = true;
      try {
        const res = await apiRequest(site, 'files/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: fmState.openFile.path }),
        });

        const cleanRestored = String(res.content ?? '').replace(/\r\n/g, '\n');
        fmState.openFile.originalContent = cleanRestored;
        fmState.openFile.hasBackup = false;
        fmState.lastRenderedLineCount = 0;
        textarea.value = cleanRestored;
        rollbackBtn.style.display = 'none';
        updateEditorView(true);
        updateDirtyState();

        const msg = t('fmRollbackSuccess', '✓ Previous version restored.');
        setStatus(msg, 'success');
        if (typeof showToast === 'function') {
          showToast(msg, 'success');
        }
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      } finally {
        rollbackBtn.disabled = false;
      }
    }

    wrapper.querySelectorAll('[data-fm-root]').forEach((btn) => {
      btn.addEventListener('click', () => {
        loadDirectory(btn.dataset.fmRoot || '');
      });
    });

    refreshDirBtn?.addEventListener('click', () => {
      loadDirectory(fmState.currentPath);
    });

    treeList?.addEventListener('click', (e) => {
      const upBtn = e.target.closest('[data-fm-up]');
      if (upBtn) {
        const parts = fmState.currentPath.split('/');
        parts.pop();
        loadDirectory(parts.join('/'));
        return;
      }

      const dirBtn = e.target.closest('[data-fm-dir]');
      if (dirBtn) {
        loadDirectory(dirBtn.dataset.fmDir);
        return;
      }

      const fileBtn = e.target.closest('[data-fm-file]');
      if (fileBtn && !fileBtn.disabled) {
        openFile(fileBtn.dataset.fmFile);
      }
    });

    textarea?.addEventListener('input', () => {
      updateEditorView(false);
      updateDirtyState();
    });

    textarea?.addEventListener('scroll', syncScroll);

    textarea?.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.value = `${textarea.value.substring(0, start)}  ${textarea.value.substring(end)}`;
        textarea.selectionStart = textarea.selectionEnd = start + 2;
        updateEditorView(false);
        updateDirtyState();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveCurrentFile();
      }
    });

    saveBtn?.addEventListener('click', saveCurrentFile);
    rollbackBtn?.addEventListener('click', rollbackCurrentFile);

    loadDirectory(fmState.currentPath);
  }

  window.OWPDFileManager = {
    renderSection,
  };
})();

```


---
## File: `extension/js/i18n.js`
```js
/**
 * OWPD - Olpo's WordPressDock
 * Description: Lightweight multi-site dashboard and companion for WordPress.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

function t(key, substitutions = []) {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

function applyI18n() {
  const uiLang = chrome.i18n.getUILanguage() || 'en';
  document.documentElement.lang = uiLang.startsWith('de') ? 'de' : 'en';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const msg = t(el.dataset.i18n);
    if (msg) el.textContent = msg;
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const msg = t(el.dataset.i18nPlaceholder);
    if (msg) el.placeholder = msg;
  });

  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const msg = t(el.dataset.i18nTitle);
    if (msg) el.title = msg;
  });
}

document.addEventListener('DOMContentLoaded', applyI18n);

```


---
## File: `extension/js/license.js`
```js
/**
 * OWPD License & Feature Gate Manager
 *
 * Free:     3 sites + all existing core features (1-Click Login, Updates, Accent Colors, JSON, Notes)
 * Pro:      6 sites + all future Pro features (hasPro() === true)
 * Ultimate: 9999 sites + identical Pro feature set (hasPro() === true)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const VERIFY_ENDPOINT = 'https://owpd.olpo.de/wp-json/owpd-license/v1/verify';
  const STORAGE_KEY_STATE = 'owpd_license_state';
  const STORAGE_KEY_INSTANCE = 'owpd_instance_id';

  const REVALIDATE_INTERVAL_MS = 12 * 60 * 60 * 1000; // Alle 12 Stunden neu prüfen
  const OFFLINE_GRACE_PERIOD_MS = 72 * 60 * 60 * 1000; // 72 Stunden Offline-Puffer

  // Instanz-Limits pro Tarif
  const TIER_SITE_LIMITS = Object.freeze({
    free: 3,
    pro: 6,
    ultimate: 9999,
  });

  const FREE_TIER_CONFIG = Object.freeze({
    plan: 'free',
    plan_label: 'Free',
    max_sites: TIER_SITE_LIMITS.free,
    features: [],
  });

  const ERROR_MESSAGES_DE = Object.freeze({
    missing_license_key: 'Bitte gib einen gültigen OWPD-Lizenzschlüssel ein.',
    license_not_found: 'Dieser Lizenzschlüssel wurde nicht gefunden. Bitte prüfe die Schreibweise.',
    license_inactive: 'Diese Lizenz ist derzeit deaktiviert oder gesperrt.',
    membership_expired: 'Deine monatliche Ko-fi Membership ist abgelaufen.',
    activation_limit_reached: 'Das Geräte-Limit für diesen Lizenzschlüssel ist erreicht.',
    network_error: 'Der Lizenzserver (owpd.olpo.de) ist momentan nicht erreichbar.',
  });

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  async function getOrCreateInstanceId() {
    const stored = await storageGet([STORAGE_KEY_INSTANCE]);
    if (stored[STORAGE_KEY_INSTANCE]) {
      return stored[STORAGE_KEY_INSTANCE];
    }

    const uuid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'owpd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

    await storageSet({ [STORAGE_KEY_INSTANCE]: uuid });
    return uuid;
  }

  function detectBrowserLabel() {
    const ua = navigator.userAgent || '';
    if (ua.includes('Edg/')) return 'Microsoft Edge';
    if (ua.includes('OPR/') || ua.includes('Opera')) return 'Opera';
    if (ua.includes('Vivaldi')) return 'Vivaldi';
    if (navigator.brave) return 'Brave Browser';
    if (ua.includes('Chrome/')) return 'Google Chrome';
    return 'Browser Extension';
  }

  function buildDefaultState() {
    return {
      valid: false,
      license_key: '',
      plan: FREE_TIER_CONFIG.plan,
      plan_label: FREE_TIER_CONFIG.plan_label,
      max_sites: TIER_SITE_LIMITS.free,
      features: [],
      max_activations: 0,
      used_activations: 0,
      expires_at: null,
      last_verified_at: 0,
      offline_grace_active: false,
    };
  }

  function dispatchLicenseChanged(state) {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('owpd:license-changed', { detail: state }));
    }
  }

  class OWPDLicenseManager {
    constructor() {
      this._state = buildDefaultState();
      this._initialized = false;
      this._initPromise = null;

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes[STORAGE_KEY_STATE]) {
            this._state = {
              ...buildDefaultState(),
              ...(changes[STORAGE_KEY_STATE].newValue || {}),
            };
            dispatchLicenseChanged(this._state);
          }
        });
      }
    }

    async init({ autoRevalidate = true } = {}) {
      if (this._initialized) {
        return this._state;
      }
      if (this._initPromise) {
        return this._initPromise;
      }

      this._initPromise = (async () => {
        const stored = await storageGet([STORAGE_KEY_STATE]);
        if (stored[STORAGE_KEY_STATE]) {
          this._state = {
            ...buildDefaultState(),
            ...stored[STORAGE_KEY_STATE],
          };
        }

        if (this._state.valid && this._state.expires_at) {
          const expiresMs = Date.parse(this._state.expires_at.replace(' ', 'T') + 'Z');
          if (!Number.isNaN(expiresMs) && expiresMs < Date.now()) {
            if (autoRevalidate && this._state.license_key) {
              await this.revalidate();
            }
          }
        }

        if (
          autoRevalidate &&
          this._state.valid &&
          this._state.license_key &&
          Date.now() - (this._state.last_verified_at || 0) > REVALIDATE_INTERVAL_MS
        ) {
          this.revalidate().catch(() => {});
        }

        this._initialized = true;
        return this._state;
      })();

      return this._initPromise;
    }

    getState() {
      return { ...this._state };
    }

    /**
     * Gibt den aktuellen Tarif zurück: 'free' | 'pro' | 'ultimate'.
     */
    getPlan() {
      return this._state.valid ? this._state.plan : 'free';
    }

    /**
     * Zentrale Prüfung für alle zukünftigen Pro-Features.
     * Pro und Ultimate besitzen exakt denselben Funktionsumfang.
     */
    hasPro() {
      return Boolean(
        this._state.valid && (this._state.plan === 'pro' || this._state.plan === 'ultimate')
      );
    }

    /**
     * Alias für zukünftige Feature-Flags (Pro & Ultimate schalten alles frei).
     */
    hasFeature(featureKey) {
      if (!featureKey) return this.hasPro();
      return this.hasPro();
    }

    /**
     * Prüft, ob eine weitere WordPress-Instanz angelegt werden darf.
     */
    canAddSite(currentSiteCount) {
      return currentSiteCount < this.getMaxSites();
    }

    /**
     * Gibt das maximale Instanz-Limit zurück (Free: 3, Pro: 6, Ultimate: 9999).
     */
    getMaxSites() {
      if (!this._state.valid) {
        return TIER_SITE_LIMITS.free;
      }
      const planFallback = TIER_SITE_LIMITS[this._state.plan] || TIER_SITE_LIMITS.pro;
      return Number(this._state.max_sites || planFallback);
    }

    async activate(rawKey) {
      const licenseKey = String(rawKey || '').trim().toUpperCase();
      if (!licenseKey) {
        return {
          ok: false,
          error: 'missing_license_key',
          message: ERROR_MESSAGES_DE.missing_license_key,
        };
      }

      return this._verifyWithServer(licenseKey, { isRevalidation: false });
    }

    async revalidate() {
      if (!this._state.license_key) {
        return { ok: false, error: 'missing_license_key' };
      }
      return this._verifyWithServer(this._state.license_key, { isRevalidation: true });
    }

    async deactivateLocal() {
      this._state = buildDefaultState();
      await storageSet({ [STORAGE_KEY_STATE]: this._state });
      dispatchLicenseChanged(this._state);
      return this._state;
    }

    async _verifyWithServer(licenseKey, { isRevalidation = false } = {}) {
      const instanceId = await getOrCreateInstanceId();
      const label = detectBrowserLabel();

      let response;
      let data;

      try {
        response = await fetch(VERIFY_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            license_key: licenseKey,
            instance_id: instanceId,
            label,
          }),
        });
        data = await response.json();
      } catch (networkErr) {
        if (
          isRevalidation &&
          this._state.valid &&
          Date.now() - (this._state.last_verified_at || 0) < OFFLINE_GRACE_PERIOD_MS
        ) {
          this._state.offline_grace_active = true;
          await storageSet({ [STORAGE_KEY_STATE]: this._state });
          return {
            ok: true,
            offlineGrace: true,
            state: this.getState(),
          };
        }

        return {
          ok: false,
          error: 'network_error',
          message: ERROR_MESSAGES_DE.network_error,
        };
      }

      if (response.ok && data && data.valid === true) {
        const plan = data.plan || 'pro';
        const defaultLimit = TIER_SITE_LIMITS[plan] || TIER_SITE_LIMITS.pro;

        const nextState = {
          valid: true,
          license_key: licenseKey,
          plan,
          plan_label: data.plan_label || (plan === 'ultimate' ? 'Ultimate' : 'Pro'),
          max_sites: Number(data.max_sites || defaultLimit),
          features: Array.isArray(data.features) ? data.features : ['pro_features'],
          max_activations: Number(data.max_activations || 3),
          used_activations: Number(data.used_activations || 1),
          expires_at: data.expires_at || null,
          last_verified_at: Date.now(),
          offline_grace_active: false,
        };

        this._state = nextState;
        await storageSet({ [STORAGE_KEY_STATE]: nextState });
        dispatchLicenseChanged(nextState);

        return {
          ok: true,
          state: this.getState(),
        };
      }

      const errorCode = (data && data.error) || 'license_inactive';
      const fallbackState = {
        ...buildDefaultState(),
        license_key: isRevalidation ? licenseKey : '',
      };

      this._state = fallbackState;
      await storageSet({ [STORAGE_KEY_STATE]: fallbackState });
      dispatchLicenseChanged(fallbackState);

      return {
        ok: false,
        error: errorCode,
        message: ERROR_MESSAGES_DE[errorCode] || `Lizenzprüfung fehlgeschlagen (${errorCode}).`,
      };
    }
  }

  const singleton = new OWPDLicenseManager();
  if (typeof self !== 'undefined') {
    self.OWPDLicense = singleton;
  }
  if (typeof window !== 'undefined') {
    window.OWPDLicense = singleton;
  }
})();

```


---
## File: `extension/js/security.js`
```js
/**
 * OWPD WPVulnerability Security Audit Client (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(function (global) {
  'use strict';

  const API_BASE = 'https://api.wpvulnerability.net';
  const CACHE_KEY = 'vulnCache';
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 Stunden Cache pro Slug
  const ERROR_CACHE_TTL_MS = 15 * 60 * 1000; // 15 Minuten Negativ-Cache bei API-/Netzwerkfehlern
  const REQUEST_TIMEOUT_MS = 10000;
  const MAX_CONCURRENT_REQUESTS = 5;
  const ALLOWED_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte', 'eq']);

  let cacheWriteQueue = Promise.resolve();

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  /**
   * Serialisiert Read-Modify-Write auf vulnCache, damit parallele Site-Scans
   * ihre Cache-Einträge nicht gegenseitig überschreiben.
   */
  function persistCacheUpdates(updates) {
    const entries = Object.entries(updates || {});
    if (entries.length === 0) return Promise.resolve();

    cacheWriteQueue = cacheWriteQueue
      .then(async () => {
        const store = await storageGet([CACHE_KEY]);
        const currentCache =
          store[CACHE_KEY] && typeof store[CACHE_KEY] === 'object' ? { ...store[CACHE_KEY] } : {};

        for (const [key, val] of entries) {
          currentCache[key] = val;
        }

        const now = Date.now();
        for (const key of Object.keys(currentCache)) {
          const entry = currentCache[key];
          const ttl = entry?.isError ? ERROR_CACHE_TTL_MS : CACHE_TTL_MS * 2;
          if (now - (entry?.ts || 0) > ttl) {
            delete currentCache[key];
          }
        }

        await storageSet({ [CACHE_KEY]: currentCache });
      })
      .catch(() => {});

    return cacheWriteQueue;
  }

  /**
   * Führt Aufgaben mit begrenzter Parallelität aus.
   */
  async function mapWithConcurrency(items, limit, workerFn) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const results = new Array(items.length);
    let nextIndex = 0;

    async function worker() {
      while (true) {
        const idx = nextIndex++;
        if (idx >= items.length) break;
        results[idx] = await workerFn(items[idx], idx);
      }
    }

    const workers = [];
    const poolSize = Math.min(limit, items.length);
    for (let i = 0; i < poolSize; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return results;
  }

  /**
   * Vergleicht zwei SemVer-ähnliche Versionsstrings (-1: a < b, 0: a == b, 1: a > b).
   */
  function compareVersions(a, b) {
    const cleanA = String(a || '').trim().replace(/^v/i, '');
    const cleanB = String(b || '').trim().replace(/^v/i, '');
    if (!cleanA || !cleanB) return 0;

    const partsA = cleanA.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
    const partsB = cleanB.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
    const maxLen = Math.max(partsA.length, partsB.length);

    for (let i = 0; i < maxLen; i++) {
      const numA = partsA[i] || 0;
      const numB = partsB[i] || 0;
      if (numA < numB) return -1;
      if (numA > numB) return 1;
    }
    return 0;
  }

  function evaluateOperator(installedVersion, targetVersion, operator) {
    if (!ALLOWED_OPERATORS.has(operator)) return false;
    const cmp = compareVersions(installedVersion, targetVersion);
    if (operator === 'gt') return cmp > 0;
    if (operator === 'gte') return cmp >= 0;
    if (operator === 'lt') return cmp < 0;
    if (operator === 'lte') return cmp <= 0;
    if (operator === 'eq') return cmp === 0;
    return false;
  }

  /**
   * Prüft strikt, ob die installierte Version laut WPVulnerability Operator-Regel betroffen ist.
   */
  function isVersionAffected(installedVersion, operatorObj) {
    if (!installedVersion || !operatorObj || typeof operatorObj !== 'object') return false;

    const minVer = String(operatorObj.min_version || '').trim();
    const minOp = String(operatorObj.min_operator || '').trim().toLowerCase();
    const maxVer = String(operatorObj.max_version || '').trim();
    const maxOp = String(operatorObj.max_operator || '').trim().toLowerCase();
    const isUnfixed = operatorObj.unfixed === '1' || operatorObj.unfixed === 1 || operatorObj.unfixed === true;

    let hasValidBound = false;

    if (minVer && minOp) {
      if (!ALLOWED_OPERATORS.has(minOp)) return false;
      if (!evaluateOperator(installedVersion, minVer, minOp)) return false;
      hasValidBound = true;
    }

    if (maxVer && maxOp) {
      if (!ALLOWED_OPERATORS.has(maxOp)) return false;
      if (!evaluateOperator(installedVersion, maxVer, maxOp)) return false;
      hasValidBound = true;
    }

    if (hasValidBound) return true;

    // Nur wenn explizit unfixed ohne widersprüchliche Versionsgrenzen gesetzt ist
    return Boolean(!minVer && !maxVer && isUnfixed);
  }

  function classifySeverity(cvssScore) {
    const score = Number(cvssScore);
    if (!Number.isFinite(score) || score <= 0) return 'medium';
    if (score >= 9.0) return 'critical';
    if (score >= 7.0) return 'high';
    if (score >= 4.0) return 'medium';
    return 'low';
  }

  function sanitizeAdvisoryUrl(rawUrl, fallbackUrl) {
    const candidate = String(rawUrl || '').trim();
    if (!candidate) return fallbackUrl;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      // Fallback verwenden
    }
    return fallbackUrl;
  }

  async function fetchApiEndpoint(path, initialCacheMap, pendingCacheUpdates, forceRefresh = false) {
    const now = Date.now();
    const cached = pendingCacheUpdates[path] || initialCacheMap[path];

    if (!forceRefresh && cached) {
      const ttl = cached.isError ? ERROR_CACHE_TTL_MS : CACHE_TTL_MS;
      if (now - cached.ts < ttl) {
        return cached.data;
      }
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      const res = await fetch(`${API_BASE}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        if (res.status === 404) {
          // 404 bedeutet in WPVulnerability: kein Eintrag bekannt
          pendingCacheUpdates[path] = { ts: now, data: null, isError: false };
          return null;
        }
        // Fehlerantworten negativ cachen, damit die API bei Störungen nicht geflutet wird
        pendingCacheUpdates[path] = {
          ts: now,
          data: cached && !cached.isError ? cached.data : null,
          isError: true,
        };
        return cached && !cached.isError ? cached.data : null;
      }

      const json = await res.json();
      const payload = json && json.data ? json.data : json;
      pendingCacheUpdates[path] = { ts: now, data: payload, isError: false };
      return payload;
    } catch {
      pendingCacheUpdates[path] = {
        ts: now,
        data: cached && !cached.isError ? cached.data : null,
        isError: true,
      };
      return cached && !cached.isError ? cached.data : null;
    }
  }

  function extractVulnerabilities(apiData, componentType, componentName, componentSlug, installedVersion) {
    if (!apiData || !Array.isArray(apiData.vulnerability)) {
      return [];
    }

    const fallbackAdvisoryUrl = `https://www.wpvulnerability.com/${componentType}/${encodeURIComponent(componentSlug)}/`;
    const findings = [];

    for (const vuln of apiData.vulnerability) {
      const operator = vuln.operator || {};
      if (!isVersionAffected(installedVersion, operator)) {
        continue;
      }

      let cvssScore = null;
      if (vuln.impact && vuln.impact.cvss && vuln.impact.cvss.score) {
        cvssScore = Number(vuln.impact.cvss.score);
      }

      const cves = [];
      let rawAdvisoryUrl = '';
      if (Array.isArray(vuln.source)) {
        for (const src of vuln.source) {
          if (src.id && String(src.id).toUpperCase().startsWith('CVE-')) {
            cves.push(String(src.id).toUpperCase());
          }
          if (!rawAdvisoryUrl && src.link) {
            rawAdvisoryUrl = src.link;
          }
        }
      }

      const isUnfixed = operator.unfixed === '1' || operator.unfixed === 1 || operator.unfixed === true;
      const fixedVersion =
        operator.max_operator === 'lt' && operator.max_version
          ? operator.max_version
          : isUnfixed
          ? ''
          : operator.max_version || '';

      findings.push({
        uuid: vuln.uuid || `${componentType}-${componentSlug}-${cves[0] || findings.length}`,
        type: componentType, // 'core' | 'plugin' | 'theme'
        slug: componentSlug,
        componentName: componentName || componentSlug,
        installedVersion: installedVersion,
        fixedVersion: fixedVersion,
        unfixed: Boolean(isUnfixed || !fixedVersion),
        title: vuln.name || `${componentName} Vulnerability`,
        description: String(vuln.description || '').slice(0, 400),
        cvss: Number.isFinite(cvssScore) ? cvssScore : null,
        severity: classifySeverity(cvssScore),
        cves: [...new Set(cves)],
        advisoryUrl: sanitizeAdvisoryUrl(rawAdvisoryUrl, fallbackAdvisoryUrl),
      });
    }

    return findings;
  }

  /**
   * Führt den kompletten Security-Scan für eine WordPress-Instanz aus.
   */
  async function scanSite(site, options = {}) {
    const { forceRefresh = false } = options;

    if (!site || !site.companionActive || !site.wpVersion) {
      return null;
    }

    const store = await storageGet([CACHE_KEY]);
    const initialCacheMap =
      store[CACHE_KEY] && typeof store[CACHE_KEY] === 'object' ? store[CACHE_KEY] : {};
    const pendingCacheUpdates = {};

    const tasks = [
      {
        path: `/core/${encodeURIComponent(site.wpVersion)}/`,
        type: 'core',
        name: 'WordPress Core',
        slug: 'wordpress',
        version: site.wpVersion,
      },
    ];

    const pluginsToCheck =
      Array.isArray(site.installedPlugins) && site.installedPlugins.length > 0
        ? site.installedPlugins
        : Array.isArray(site.pluginsUpdates)
        ? site.pluginsUpdates.filter((p) => p.slug)
        : [];

    for (const plugin of pluginsToCheck) {
      if (!plugin.slug || !plugin.version) continue;
      tasks.push({
        path: `/plugin/${encodeURIComponent(plugin.slug)}/`,
        type: 'plugin',
        name: plugin.name || plugin.slug,
        slug: plugin.slug,
        version: plugin.version,
      });
    }

    const themesToCheck =
      Array.isArray(site.installedThemes) && site.installedThemes.length > 0
        ? site.installedThemes
        : Array.isArray(site.themesUpdates)
        ? site.themesUpdates.filter((t) => t.slug)
        : [];

    for (const theme of themesToCheck) {
      if (!theme.slug || !theme.version) continue;
      tasks.push({
        path: `/theme/${encodeURIComponent(theme.slug)}/`,
        type: 'theme',
        name: theme.name || theme.slug,
        slug: theme.slug,
        version: theme.version,
      });
    }

    const nestedResults = await mapWithConcurrency(tasks, MAX_CONCURRENT_REQUESTS, async (task) => {
      const apiData = await fetchApiEndpoint(
        task.path,
        initialCacheMap,
        pendingCacheUpdates,
        forceRefresh
      );
      if (!apiData) return [];
      return extractVulnerabilities(apiData, task.type, task.name, task.slug, task.version);
    });

    await persistCacheUpdates(pendingCacheUpdates);

    const allFindings = nestedResults.flat();

    // Nach Schweregrad & CVSS sortieren
    const severityOrder = { critical: 4, high: 3, medium: 2, low: 1 };
    allFindings.sort((a, b) => {
      const diff = (severityOrder[b.severity] || 0) - (severityOrder[a.severity] || 0);
      if (diff !== 0) return diff;
      return (b.cvss || 0) - (a.cvss || 0);
    });

    const counts = {
      total: allFindings.length,
      critical: allFindings.filter((f) => f.severity === 'critical').length,
      high: allFindings.filter((f) => f.severity === 'high').length,
      medium: allFindings.filter((f) => f.severity === 'medium').length,
      low: allFindings.filter((f) => f.severity === 'low').length,
      core: allFindings.filter((f) => f.type === 'core').length,
      plugins: allFindings.filter((f) => f.type === 'plugin').length,
      themes: allFindings.filter((f) => f.type === 'theme').length,
    };

    const maxCvss = allFindings.reduce((max, f) => (f.cvss && f.cvss > max ? f.cvss : max), 0);

    return {
      scannedAt: Date.now(),
      pluginsScanned: pluginsToCheck.length,
      themesScanned: themesToCheck.length,
      counts,
      maxCvss: maxCvss > 0 ? maxCvss : null,
      items: allFindings,
    };
  }

  global.OWPDSecurity = {
    scanSite,
    compareVersions,
    isVersionAffected,
  };
})(typeof self !== 'undefined' ? self : window);

```


---
## File: `extension/js/sidepanel.js`
```js
/**
 * OWPD Browser Sidepanel Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const SEARCH_DEBOUNCE_MS = 150;

  let state = {
    sites: [],
    prefs: {
      themeMode: 'system',
      accentColor: 'carbon-orange',
    },
    searchQuery: '',
    missingPermissions: new Set(),
  };

  let searchDebounceTimer = null;

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  function t(key, fallback = '', substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];

    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }

    let out = fallback || key;
    subs.forEach((val, idx) => {
      out = out.replace(`$${idx + 1}`, val);
    });
    return out;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isLocalDevelopmentHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.test')
    );
  }

  function validateAndNormalizeSiteUrl(rawUrl) {
    const value = String(rawUrl || '').trim();
    if (!value) {
      return { ok: false, error: t('invalidUrlEmpty', 'URL is required.') };
    }

    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return { ok: false, error: t('invalidUrlSyntax', 'Invalid URL format.') };
    }

    const isHttps = parsed.protocol === 'https:';
    const isAllowedHttp = parsed.protocol === 'http:' && isLocalDevelopmentHost(parsed.hostname);

    if (!isHttps && !isAllowedHttp) {
      return {
        ok: false,
        error: t(
          'httpsRequiredError',
          'Only HTTPS URLs are allowed (HTTP is only permitted for localhost, .local, or .test).'
        ),
      };
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
    return { ok: true, url: normalized, origin: parsed.origin };
  }

  function getOriginPattern(siteUrl) {
    try {
      const parsed = new URL(siteUrl);
      return `${parsed.origin}/*`;
    } catch {
      return null;
    }
  }

  function hasHostPermissionForSite(siteUrl) {
    return new Promise((resolve) => {
      if (!chrome?.permissions?.contains) {
        resolve(true);
        return;
      }
      const pattern = getOriginPattern(siteUrl);
      if (!pattern) {
        resolve(false);
        return;
      }
      chrome.permissions.contains({ origins: [pattern] }, (granted) => {
        if (chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        resolve(Boolean(granted));
      });
    });
  }

  function requestHostPermissionForOrigin(origin) {
    return new Promise((resolve) => {
      if (!chrome?.permissions?.request) {
        resolve(true);
        return;
      }
      const cleanOrigin = String(origin || '').replace(/\/+$/, '');
      chrome.permissions.request({ origins: [`${cleanOrigin}/*`] }, (granted) => {
        if (chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        resolve(Boolean(granted));
      });
    });
  }

  async function refreshMissingPermissions() {
    const missing = new Set();
    await Promise.all(
      state.sites.map(async (site) => {
        if (!site || !site.url) return;
        const granted = await hasHostPermissionForSite(site.url);
        if (!granted) {
          missing.add(site.id);
        }
      })
    );
    state.missingPermissions = missing;
  }

  function hasProOrUltimate() {
    if (!window.OWPDLicense) return false;
    if (typeof window.OWPDLicense.hasPro === 'function') {
      return window.OWPDLicense.hasPro();
    }
    const lic = getLicenseState();
    return Boolean(lic.valid && (lic.plan === 'pro' || lic.plan === 'ultimate'));
  }

  function canAddSite(count) {
    return window.OWPDLicense ? window.OWPDLicense.canAddSite(count) : count < 3;
  }

  function getMaxSites() {
    return window.OWPDLicense ? window.OWPDLicense.getMaxSites() : 3;
  }

  function getLicenseState() {
    return window.OWPDLicense
      ? window.OWPDLicense.getState()
      : { valid: false, plan: 'free', plan_label: 'Free', max_sites: 3 };
  }

  function getSiteUpdateCount(site) {
    if (typeof site.updatesCount === 'number') return site.updatesCount;
    return (
      (site.pluginsCount || 0) +
      (site.themesCount || 0) +
      (site.translationsCount || 0) +
      (site.coreUpdate ? 1 : 0)
    );
  }

  function renderStatusBadge(site) {
    if (state.missingPermissions.has(site.id)) {
      return `<span class="owpd-badge owpd-badge--auth_error"><span class="owpd-dot"></span>${escapeHtml(t('permissionRequiredBadge', 'Permission'))}</span>`;
    }
    if (site.status === 'online') {
      return `<span class="owpd-badge owpd-badge--online"><span class="owpd-dot"></span>${escapeHtml(t('statusOnline', 'Online'))}</span>`;
    }
    if (site.status === 'auth_error') {
      return `<span class="owpd-badge owpd-badge--auth_error"><span class="owpd-dot"></span>${escapeHtml(t('statusAuthError', 'Auth Error'))}</span>`;
    }
    if (site.status === 'offline' || site.status === 'error') {
      return `<span class="owpd-badge owpd-badge--offline"><span class="owpd-dot"></span>${escapeHtml(t('statusOffline', 'Offline'))}</span>`;
    }
    return `<span class="owpd-badge owpd-badge--neutral"><span class="owpd-dot"></span>${escapeHtml(t('statusUnchecked', 'Unchecked'))}</span>`;
  }

  function renderSecurityMetaBadge(site) {
    if (!site.companionActive) return '';

    if (!hasProOrUltimate()) {
      return `<span class="owpd-badge owpd-badge--pro-locked" data-action="open-details" data-id="${escapeHtml(site.id)}">⛨ Security · PRO</span>`;
    }

    if (!site.security || !site.security.counts) return '';

    const { total = 0, critical = 0, high = 0 } = site.security.counts;
    if (total === 0) {
      return `<span class="owpd-badge owpd-badge--online" style="cursor:pointer;" data-action="open-security" data-id="${escapeHtml(site.id)}">⛨ 0 Vulns</span>`;
    }

    const isSevere = critical > 0 || high > 0;
    const badgeClass = isSevere ? 'owpd-badge--danger' : 'owpd-badge--updates';
    const label =
      critical > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${critical} Crit`
        : high > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${high} High`
        : `${total} Vuln${total === 1 ? '' : 's'}`;

    return `<span class="owpd-badge ${badgeClass}" style="cursor:pointer;" data-action="open-security" data-id="${escapeHtml(site.id)}">⚠ ${escapeHtml(label)}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    window.addEventListener('owpd:license-changed', () => {
      renderPlanBadge();
      renderActiveTabBox();
      renderSitesList();
    });

    chrome.storage.onChanged.addListener(async (changes, area) => {
      if (area !== 'local') return;
      if (changes.sites) {
        state.sites = Array.isArray(changes.sites.newValue) ? changes.sites.newValue : [];
        await refreshMissingPermissions();
        renderActiveTabBox();
        renderSitesList();
      }
      if (changes.themeMode || changes.accentColor) {
        if (changes.themeMode) state.prefs.themeMode = changes.themeMode.newValue || 'system';
        if (changes.accentColor) state.prefs.accentColor = changes.accentColor.newValue || 'carbon-orange';
        syncThemeUI();
      }
    });

    const data = await storageGet(['sites', 'themeMode', 'accentColor']);
    state.sites = Array.isArray(data.sites) ? data.sites : [];
    state.prefs = {
      themeMode: data.themeMode || 'system',
      accentColor: data.accentColor || 'carbon-orange',
    };

    syncThemeUI();
    bindHeaderEvents();
    renderPlanBadge();
    await refreshMissingPermissions();
    await renderActiveTabBox();
    renderSitesList();
  });

  function syncThemeUI() {
    if (typeof applyThemeAndAccent === 'function') {
      applyThemeAndAccent(state.prefs.themeMode, state.prefs.accentColor);
    }
  }

  function renderPlanBadge() {
    const badge = document.getElementById('sp-plan-badge');
    if (badge) {
      badge.textContent = getLicenseState().plan_label || 'Free';
    }
  }

  // ---------------------------------------------------------------------------
  // Header & Suche
  // ---------------------------------------------------------------------------

  function bindHeaderEvents() {
    const themeBtn = document.getElementById('sp-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', async () => {
        const order = ['system', 'light', 'dark'];
        const next = order[(order.indexOf(state.prefs.themeMode) + 1) % order.length];
        state.prefs.themeMode = next;
        await storageSet({ themeMode: next });
        syncThemeUI();
      });
    }

    const refreshBtn = document.getElementById('sp-refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
      });
    }

    const openDashBtn = document.getElementById('sp-open-dashboard');
    if (openDashBtn) {
      openDashBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
      });
    }

    const searchInput = document.getElementById('sp-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const value = e.target.value.trim().toLowerCase();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          state.searchQuery = value;
          renderSitesList();
        }, SEARCH_DEBOUNCE_MS);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Aktiver Tab Kontext (.sp-active-context)
  // ---------------------------------------------------------------------------

  async function renderActiveTabBox() {
    const box = document.getElementById('sp-active-tab-box');
    if (!box) return;

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.startsWith('http')) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    let parsedTabUrl;
    try {
      parsedTabUrl = new URL(tab.url);
    } catch {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    const origin = parsedTabUrl.origin;
    const matched = state.sites.find((s) => {
      try {
        return new URL(s.url).origin === origin;
      } catch {
        return s.url.replace(/\/+$/, '') === origin;
      }
    });

    if (matched) {
      const cleanUrl = matched.url.replace(/\/+$/, '');
      const isWpAdmin = parsedTabUrl.pathname.includes('/wp-admin');
      const hasAutoLogin = Boolean(matched.username && matched.appPassword);
      const missingPerm = state.missingPermissions.has(matched.id);
      const bricksBaseUrl = `${parsedTabUrl.origin}${parsedTabUrl.pathname}`;

      box.hidden = false;
      box.innerHTML = `
        <div class="sp-active-context">
          <div class="sp-active-context__label">${escapeHtml(t('activeTabDetected', 'Active tab detected'))}</div>
          <div class="sp-active-context__title">${escapeHtml(matched.name)}</div>
          ${
            missingPerm
              ? `<div style="margin: 0.6rem 0; font-size: 1.15rem; color: var(--danger);">
                   ${escapeHtml(t('hostPermissionMissingHint', 'Browser host permission missing for status & auto-login.'))}
                 </div>`
              : ''
          }
          <div class="sp-active-context__links">
            ${
              missingPerm
                ? `<button type="button" class="owpd-btn owpd-btn--primary owpd-btn--sm" id="sp-context-grant-perm" data-site-id="${escapeHtml(matched.id)}">${escapeHtml(t('grantPermissionBtn', 'Grant Access'))}</button>`
                : isWpAdmin
                ? `<a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener noreferrer">Frontend ↗</a>`
                : hasAutoLogin
                ? `<button type="button" class="owpd-btn owpd-btn--login owpd-btn--sm" id="sp-context-autologin" data-site-id="${escapeHtml(matched.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                : `<a class="owpd-btn owpd-btn--login owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener noreferrer">WP-Admin</a>`
            }
            <a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/plugins.php" target="_blank" rel="noopener noreferrer">${escapeHtml(t('plugins', 'Plugins'))}</a>
            <a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/update-core.php" target="_blank" rel="noopener noreferrer">${escapeHtml(t('updates', 'Updates'))}</a>
            ${
              matched.bricksActive
                ? `<a class="owpd-btn owpd-btn--sm" href="${escapeHtml(bricksBaseUrl)}?bricks=run" target="_blank" rel="noopener noreferrer">Bricks</a>`
                : ''
            }
          </div>
        </div>
      `;

      document.getElementById('sp-context-grant-perm')?.addEventListener('click', async () => {
        const granted = await requestHostPermissionForOrigin(origin);
        if (granted) {
          await refreshMissingPermissions();
          await renderActiveTabBox();
          renderSitesList();
          chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: matched.id });
        }
      });

      document.getElementById('sp-context-autologin')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId: btn.dataset.siteId }, (res) => {
          btn.disabled = false;
          btn.textContent = originalText;
          if (chrome.runtime.lastError || !res?.ok) {
            alert(
              t(
                'loginFailed',
                '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                [res?.error || chrome.runtime.lastError?.message || 'Error']
              )
            );
          }
        });
      });
      return;
    }

    const urlValidation = validateAndNormalizeSiteUrl(origin);
    const allowed = canAddSite(state.sites.length);
    const maxSites = getMaxSites();
    const lic = getLicenseState();
    const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';

    box.hidden = false;
    box.innerHTML = `
      <div class="sp-active-context" style="display:flex;justify-content:space-between;align-items:center;gap:0.8rem;">
        <div style="min-width:0;">
          <div class="sp-active-context__label">${escapeHtml(t('activeTabDetected', 'Active tab detected'))}</div>
          <div class="owpd-master-card__url" style="margin-top:0;">${escapeHtml(origin.replace(/^https?:\/\//, ''))}</div>
        </div>
        <button type="button" id="sp-quick-add-btn" class="owpd-btn owpd-btn--sm ${allowed && urlValidation.ok ? 'owpd-btn--primary' : ''}">
          ${!urlValidation.ok ? 'HTTPS only' : allowed ? '+ Add' : `Limit (${state.sites.length}/${maxSites})`}
        </button>
      </div>
    `;

    const quickAddBtn = document.getElementById('sp-quick-add-btn');
    if (quickAddBtn) {
      quickAddBtn.addEventListener('click', async () => {
        if (!urlValidation.ok) {
          alert(urlValidation.error);
          return;
        }

        // Frischen Stand aus Storage laden, um Lost-Update-Race zu vermeiden
        const latestStore = await storageGet(['sites']);
        const currentSites = Array.isArray(latestStore.sites) ? latestStore.sites : [];

        if (!canAddSite(currentSites.length)) {
          alert(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [currentSites.length, maxSites, nextPlan]
            )
          );
          return;
        }

        if (currentSites.some((s) => s.url.replace(/\/+$/, '') === urlValidation.url)) {
          state.sites = currentSites;
          await renderActiveTabBox();
          renderSitesList();
          return;
        }

        const granted = await requestHostPermissionForOrigin(urlValidation.origin);
        if (!granted) {
          alert(
            t(
              'hostPermissionDenied',
              'Host permission was denied. OWPD cannot connect to this site without permission.'
            )
          );
          return;
        }

        const now = Date.now();
        const newSite = {
          id: 'site-' + now.toString(36) + Math.random().toString(36).slice(2, 6),
          name: tab.title ? tab.title.split('–')[0].trim() : urlValidation.origin.replace(/^https?:\/\//, ''),
          url: urlValidation.url,
          category: '',
          username: '',
          appPassword: '',
          notes: '',
          status: 'neutral',
          createdAt: now,
          updatedAt: now,
        };

        const updatedSites = [...currentSites, newSite];
        await storageSet({ sites: updatedSites });
        state.sites = updatedSites;
        await refreshMissingPermissions();
        await renderActiveTabBox();
        renderSitesList();

        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: newSite.id });
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Site-Karten (.sp-card → exakt wie Master Card)
  // ---------------------------------------------------------------------------

  function renderSitesList() {
    const list = document.getElementById('sp-sites-list');
    if (!list) return;

    const filtered = state.sites.filter((site) => {
      if (!state.searchQuery) return true;
      const hay = `${site.name} ${site.url} ${site.category || ''}`.toLowerCase();
      return hay.includes(state.searchQuery);
    });

    if (filtered.length === 0) {
      list.innerHTML = `
        <div class="owpd-empty">
          <p style="margin:0 0 1rem;">${escapeHtml(t('emptyDock', 'No WordPress sites in your dock yet.'))}</p>
          <button type="button" id="sp-empty-dash-btn" class="owpd-btn owpd-btn--primary owpd-btn--sm">
            ${escapeHtml(t('createInDashboard', 'Add in Dashboard'))}
          </button>
        </div>
      `;
      document.getElementById('sp-empty-dash-btn')?.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
      });
      return;
    }

    list.innerHTML = filtered
      .map((site) => {
        const cleanUrl = site.url.replace(/\/+$/, '');
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const missingPerm = state.missingPermissions.has(site.id);
        const updatesTotal = getSiteUpdateCount(site);

        const wpBadge = site.wpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
          : '';
        const phpBadge = site.phpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
          : '';
        const updateBadge =
          updatesTotal > 0
            ? `<span class="owpd-badge owpd-badge--updates">${
                updatesTotal === 1
                  ? escapeHtml(t('updateSingle', '1 Update'))
                  : escapeHtml(t('updatePlural', '$1 Updates', [updatesTotal]))
              }</span>`
            : site.companionActive
            ? `<span class="owpd-badge owpd-badge--online">${escapeHtml(t('upToDate', 'Up to date'))}</span>`
            : '';

        const securityBadge = renderSecurityMetaBadge(site);

        return `
          <article class="sp-card owpd-master-card" data-id="${escapeHtml(site.id)}">
            <div class="owpd-master-card__top">
              <div>
                <h3 class="owpd-master-card__name">${escapeHtml(site.name)}</h3>
                <a href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener noreferrer" class="owpd-master-card__url">
                  ${escapeHtml(cleanUrl.replace(/^https?:\/\//, ''))}
                </a>
              </div>
              ${renderStatusBadge(site)}
            </div>

            <div class="owpd-master-card__meta">
              ${wpBadge}
              ${phpBadge}
              ${updateBadge}
              ${securityBadge}
            </div>

            <div class="owpd-master-card__actions">
              ${
                missingPerm
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--primary" data-action="grant-permission" data-id="${escapeHtml(site.id)}">${escapeHtml(t('grantPermissionBtn', 'Grant Access'))}</button>`
                  : hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                  : `<a href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener noreferrer" class="owpd-btn owpd-btn--sm owpd-btn--login">${escapeHtml(t('adminShort', 'Admin'))}</a>`
              }
              <button type="button" class="owpd-btn owpd-btn--sm" data-action="open-details" data-id="${escapeHtml(site.id)}">${escapeHtml(t('detailsArrow', 'Details →'))}</button>
            </div>
          </article>
        `;
      })
      .join('');

    list.querySelectorAll('[data-action="grant-permission"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const site = state.sites.find((s) => s.id === btn.dataset.id);
        if (!site) return;
        try {
          const origin = new URL(site.url).origin;
          const granted = await requestHostPermissionForOrigin(origin);
          if (granted) {
            await refreshMissingPermissions();
            await renderActiveTabBox();
            renderSitesList();
            chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
          }
        } catch {
          // Ungültige URL
        }
      });
    });

    list.querySelectorAll('[data-action="autologin"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const siteId = btn.dataset.id;
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId }, (res) => {
          btn.disabled = false;
          btn.textContent = origText;
          if (chrome.runtime.lastError || !res?.ok) {
            alert(
              t(
                'loginFailed',
                '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                [res?.error || chrome.runtime.lastError?.message || 'Error']
              )
            );
          }
        });
      });
    });

    list.querySelectorAll('[data-action="open-details"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD', siteId: btn.dataset.id });
      });
    });

    list.querySelectorAll('[data-action="open-security"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD', siteId: `${btn.dataset.id}&sec=1` });
      });
    });
  }
})();

```


---
## File: `extension/js/themes.js`
```js
/**
 * OWPD - Olpo's WordPressDock
 * Description: Lightweight multi-site dashboard and companion for WordPress.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

const OWPD_ACCENTS = {
  'carbon-orange': {
    labelKey: 'accentOrange',
    swatch: '#e8501f',
    light: {
      primary: '#e8501f',
      hover: '#c9400f',
      onPrimary: '#ffffff',
      soft: 'rgba(232, 80, 31, 0.08)',
      ring: 'rgba(232, 80, 31, 0.45)'
    },
    dark: {
      primary: '#ff6a3d',
      hover: '#ff8a63',
      onPrimary: '#1a0a04',
      soft: 'rgba(255, 106, 61, 0.11)',
      ring: 'rgba(255, 106, 61, 0.5)'
    }
  },
  'electric-cobalt': {
    labelKey: 'accentCobalt',
    swatch: '#2563eb',
    light: {
      primary: '#2563eb',
      hover: '#1d4ed8',
      onPrimary: '#ffffff',
      soft: 'rgba(37, 99, 235, 0.08)',
      ring: 'rgba(37, 99, 235, 0.45)'
    },
    dark: {
      primary: '#60a5fa',
      hover: '#93c5fd',
      onPrimary: '#08152b',
      soft: 'rgba(96, 165, 250, 0.12)',
      ring: 'rgba(96, 165, 250, 0.5)'
    }
  },
  'emerald-mint': {
    labelKey: 'accentEmerald',
    swatch: '#059669',
    light: {
      primary: '#059669',
      hover: '#047857',
      onPrimary: '#ffffff',
      soft: 'rgba(5, 150, 105, 0.08)',
      ring: 'rgba(5, 150, 105, 0.45)'
    },
    dark: {
      primary: '#34d399',
      hover: '#6ee7b7',
      onPrimary: '#041f15',
      soft: 'rgba(52, 211, 153, 0.11)',
      ring: 'rgba(52, 211, 153, 0.5)'
    }
  },
  'amber-volt': {
    labelKey: 'accentAmber',
    swatch: '#d97706',
    light: {
      primary: '#d97706',
      hover: '#b45309',
      onPrimary: '#ffffff',
      soft: 'rgba(217, 119, 6, 0.09)',
      ring: 'rgba(217, 119, 6, 0.45)'
    },
    dark: {
      primary: '#fbbf24',
      hover: '#fcd34d',
      onPrimary: '#241502',
      soft: 'rgba(251, 191, 36, 0.12)',
      ring: 'rgba(251, 191, 36, 0.5)'
    }
  },
  'cyber-violet': {
    labelKey: 'accentViolet',
    swatch: '#7c3aed',
    light: {
      primary: '#7c3aed',
      hover: '#6d28d9',
      onPrimary: '#ffffff',
      soft: 'rgba(124, 58, 237, 0.08)',
      ring: 'rgba(124, 58, 237, 0.45)'
    },
    dark: {
      primary: '#a78bfa',
      hover: '#c4b5fd',
      onPrimary: '#16092e',
      soft: 'rgba(167, 139, 250, 0.12)',
      ring: 'rgba(167, 139, 250, 0.5)'
    }
  },
  'crimson-rose': {
    labelKey: 'accentCrimson',
    swatch: '#e11d48',
    light: {
      primary: '#e11d48',
      hover: '#be123c',
      onPrimary: '#ffffff',
      soft: 'rgba(225, 29, 72, 0.08)',
      ring: 'rgba(225, 29, 72, 0.45)'
    },
    dark: {
      primary: '#fb7185',
      hover: '#fda4af',
      onPrimary: '#29060e',
      soft: 'rgba(251, 113, 133, 0.12)',
      ring: 'rgba(251, 113, 133, 0.5)'
    }
  }
};

const systemDarkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function resolveEffectiveTheme(themeMode) {
  if (themeMode === 'dark' || themeMode === 'light') {
    return themeMode;
  }
  return systemDarkMedia.matches ? 'dark' : 'light';
}

function applyThemeAndAccent(themeMode = 'system', accentKey = 'carbon-orange') {
  const effectiveTheme = resolveEffectiveTheme(themeMode);
  document.documentElement.setAttribute('data-theme', effectiveTheme);
  document.documentElement.setAttribute('data-theme-mode', themeMode);

  const accentConfig = OWPD_ACCENTS[accentKey] || OWPD_ACCENTS['carbon-orange'];
  const tokens = accentConfig[effectiveTheme];
  const rootStyle = document.documentElement.style;

  rootStyle.setProperty('--primary', tokens.primary);
  rootStyle.setProperty('--primary-hover', tokens.hover);
  rootStyle.setProperty('--on-primary', tokens.onPrimary);
  rootStyle.setProperty('--primary-soft', tokens.soft);
  rootStyle.setProperty('--primary-ring', tokens.ring);
  rootStyle.setProperty('--logo-dot', tokens.primary);
}

async function initThemeEngine() {
  const { themeMode = 'system', accentColor = 'carbon-orange' } = await chrome.storage.local.get([
    'themeMode',
    'accentColor'
  ]);
  applyThemeAndAccent(themeMode, accentColor);

  // Live auf OS-Systemwechsel reagieren, wenn "system" gewählt ist
  systemDarkMedia.addEventListener('change', async () => {
    const current = await chrome.storage.local.get(['themeMode', 'accentColor']);
    if ((current.themeMode || 'system') === 'system') {
      applyThemeAndAccent('system', current.accentColor || 'carbon-orange');
    }
  });

  // Synchronisation zwischen Side Panel und Dashboard
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.themeMode || changes.accentColor)) {
      chrome.storage.local.get(['themeMode', 'accentColor']).then((data) => {
        applyThemeAndAccent(data.themeMode || 'system', data.accentColor || 'carbon-orange');
      });
    }
  });
}

initThemeEngine();

```


---
## File: `extension/js/updater.js`
```js
/**
 * OWPD Remote Updates Controller
 * Free: Individual Core, Plugin, Theme & Translation updates
 * Pro / Ultimate: Checkbox multi-select & batch updates with live progress
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.2.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */
(() => {
  'use strict';

  function t(key, fallback = '', substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];

    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }

    let out = fallback || key;
    subs.forEach((val, idx) => {
      out = out.replace(`$${idx + 1}`, val);
    });
    return out;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function encodeBasicAuth(username, appPassword) {
    const raw = `${username}:${appPassword}`;
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  // Fallback-Icons (analog zu WordPress update-core.php)
  const FALLBACK_PLUGIN_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M16 7V3h-2v4h-4V3H8v4H6v5c0 2.97 2.16 5.43 5 5.91V21h2v-3.09c2.84-.48 5-2.94 5-5.91V7h-2z"/>
    </svg>
  `;

  const FALLBACK_THEME_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M18 4V3c0-.55-.45-1-1-1H5c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V6h1v4H9v11c0 .55.45 1 1 1h2c.55 0 1-.45 1-1v-9h8V4h-3z"/>
    </svg>
  `;

  const FALLBACK_CORE_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.486 2 2 6.486 2 12s4.486 10 10 10 10-4.486 10-10S17.514 2 12 2zm0 18c-4.411 0-8-3.589-8-8 0-1.15.249-2.241.689-3.23l3.797 10.405C6.245 18.089 4 15.308 4 12zm8 0c-.781 0-1.535-.116-2.249-.324l2.388-6.938 2.447 6.706c.016.039.035.075.055.111A7.943 7.943 0 0 1 12 20zm1.106-11.732c.48-.025.912-.076.912-.076.43-.051.379-.682-.051-.657 0 0-1.291.101-2.125.101-.784 0-2.101-.101-2.101-.101-.43-.025-.481.632-.051.657 0 0 .407.051.836.076l1.242 3.404-1.745 5.233-2.903-8.637c.481-.025.912-.076.912-.076.43-.051.379-.682-.051-.657 0 0-1.291.101-2.125.101-.15 0-.326-.004-.511-.01C6.817 5.29 9.234 4 12 4c2.083 0 3.98.797 5.405 2.102-.034-.002-.067-.007-.102-.007-.784 0-1.34.682-1.34 1.415 0 .657.379 1.213.784 1.87.303.531.657 1.213.657 2.198 0 .682-.262 1.473-.606 2.576l-.795 2.655-2.897-8.541z"/>
    </svg>
  `;

  // Laufzeit-State pro Site (Auswahl, Warteschlange & Live-Fortschritt)
  const siteStates = new Map();
  let unloadGuardBound = false;

  function getSiteState(siteId) {
    if (!siteStates.has(siteId)) {
      siteStates.set(siteId, {
        selectedPlugins: new Set(),
        selectedThemes: new Set(),
        updatingKeys: new Set(),
        queuedKeys: new Set(),
        completedKeys: new Set(),
        errorsByKey: new Map(),
        progress: null, // { current: number, total: number, label: string, successCount: number, failCount: number, phase: 'running'|'syncing'|'done'|'error' }
      });
    }
    return siteStates.get(siteId);
  }

  function isAnySiteUpdating() {
    for (const st of siteStates.values()) {
      if (st.updatingKeys.size > 0 || (st.progress && (st.progress.phase === 'running' || st.progress.phase === 'syncing'))) {
        return true;
      }
    }
    return false;
  }

  function handleBeforeUnload(e) {
    if (!isAnySiteUpdating()) return;
    e.preventDefault();
    e.returnValue = t('updRunningGuardMsg', 'Remote updates are currently in progress. Leave this page anyway?');
    return e.returnValue;
  }

  function syncUnloadGuard() {
    const running = isAnySiteUpdating();
    if (running && !unloadGuardBound) {
      window.addEventListener('beforeunload', handleBeforeUnload);
      unloadGuardBound = true;
    } else if (!running && unloadGuardBound) {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unloadGuardBound = false;
    }
  }

  function resolvePluginTarget(p) {
    if (p.plugin) return String(p.plugin);
    if (p.slug) return `${p.slug}/${p.slug}.php`;
    return '';
  }

  function renderIconBox(iconUrl, fallbackSvg) {
    if (iconUrl && /^https?:\/\//i.test(iconUrl)) {
      return `
        <div class="owpd-plugin-icon">
          <img src="${escapeHtml(iconUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">
        </div>
      `;
    }
    return `<div class="owpd-plugin-icon">${fallbackSvg}</div>`;
  }

  function attachImageFallbacks(container) {
    container.querySelectorAll('.owpd-plugin-icon img').forEach((img) => {
      img.addEventListener('error', () => {
        const box = img.parentElement;
        if (box) {
          box.innerHTML = FALLBACK_PLUGIN_SVG;
        }
      }, { once: true });
    });
  }

  function renderLiveProgressHtml(st) {
    const p = st.progress;
    if (!p || p.total <= 0) return '';

    let pct = 0;
    let statusText = '';
    let barColor = 'var(--accent, #e8501f)';
    let textColor = 'var(--text-main)';

    if (p.phase === 'running') {
      // Aktiver Schritt zählt halb (Start bis Abschluss), damit der Balken sofort sichtbar anläuft
      const effectiveStep = Math.max(0.25, (p.current - 1) + 0.5);
      pct = Math.min(95, Math.round((effectiveStep / p.total) * 100));
      statusText = t(
        'updProgressStep',
        'Aktualisiere ($1 / $2): $3…',
        [p.current, p.total, p.label]
      );
    } else if (p.phase === 'syncing') {
      pct = 96;
      statusText = t(
        'updProgressSyncing',
        'Updates installiert – aktualisiere Seitenstatus & Sicherheits-Check…'
      );
    } else if (p.phase === 'done') {
      pct = 100;
      barColor = 'var(--success, #16a34a)';
      textColor = 'var(--success, #16a34a)';
      statusText = t(
        'updProgressDone',
        '✓ Alle $1 Update(s) erfolgreich abgeschlossen.',
        [p.successCount]
      );
    } else if (p.phase === 'error') {
      pct = 100;
      barColor = p.successCount > 0 ? 'var(--warning, #d97706)' : 'var(--danger, #dc2626)';
      textColor = barColor;
      statusText = p.successCount > 0
        ? t('updProgressPartial', '⚠ $1 aktualisiert, $2 fehlgeschlagen.', [p.successCount, p.failCount])
        : t('updProgressFailed', '✕ Update fehlgeschlagen.');
    }

    const countersHtml = (p.successCount > 0 || p.failCount > 0)
      ? `<span style="margin-left:0.8rem;opacity:0.85;">(${p.successCount > 0 ? `✓ ${p.successCount}` : ''}${p.successCount > 0 && p.failCount > 0 ? ' · ' : ''}${p.failCount > 0 ? `✕ ${p.failCount}` : ''})</span>`
      : '';

    return `
      <div class="owpd-upd-progress" id="owpd-upd-progress">
        <div class="owpd-upd-progress__track">
          <div class="owpd-upd-progress__bar" style="width:${pct}%;background:${barColor};"></div>
        </div>
        <div class="owpd-upd-progress__meta" style="color:${textColor};">
          <span class="owpd-upd-progress__label">
            ${p.phase === 'running' || p.phase === 'syncing' ? '<span class="owpd-upd-pulse"></span>' : ''}
            <span>${escapeHtml(statusText)}</span>
            ${countersHtml}
          </span>
          <span class="owpd-upd-progress__pct">${pct}%</span>
        </div>
      </div>
    `;
  }

  function renderRowActionContent(key, st, defaultLabel, disabledAttr) {
    const updating = st.updatingKeys.has(key);
    const queued = st.queuedKeys.has(key);
    const completed = st.completedKeys.has(key);

    if (updating) {
      return `
        <span class="owpd-upd-status-pill owpd-upd-status-pill--running">
          <span class="owpd-upd-pulse"></span>
          <span>${escapeHtml(t('updActionUpdating', 'Aktualisiere…'))}</span>
        </span>
      `;
    }

    if (queued) {
      return `
        <span class="owpd-upd-status-pill owpd-upd-status-pill--queued">
          ${escapeHtml(t('updActionQueued', 'In Warteschlange'))}
        </span>
      `;
    }

    if (completed) {
      return `
        <span class="owpd-upd-status-pill owpd-upd-status-pill--done">
          ✓ ${escapeHtml(t('updActionDone', 'Aktualisiert'))}
        </span>
      `;
    }

    const [type, ...rest] = key.split(':');
    const target = rest.join(':');

    return `
      <button
        type="button"
        class="owpd-btn owpd-btn--sm"
        data-upd-single-type="${escapeHtml(type)}"
        data-upd-single-target="${escapeHtml(target)}"
        ${disabledAttr}
      >
        ${escapeHtml(defaultLabel)}
      </button>
    `;
  }

  async function executeSingleUpdateRequest(site, type, target) {
    const cleanUrl = String(site.url || '').trim().replace(/\/+$/, '');
    const endpoint = `${cleanUrl}/wp-json/owpd/v1/updates/run`;
    const token = encodeBasicAuth(site.username, site.appPassword);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Basic ${token}`,
          'X-OWPD-Authorization': `Basic ${token}`,
        },
        body: JSON.stringify({ type, target }),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await res.json();
      } catch (_) {
        data = null;
      }

      if (res.status === 404 && data && data.code === 'rest_no_route') {
        throw new Error(
          t('updCompanionVersionHint', 'Please update the OWPD Companion plugin on this site to use remote updates.')
        );
      }

      if (!res.ok || !data || data.ok === false) {
        const msg = (data && data.message) ? data.message : `HTTP ${res.status}`;
        throw new Error(msg);
      }

      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Request timed out (120s).');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function renderSection(containerEl, site, options = {}) {
    if (!containerEl) return;

    const {
      hasPro = false,
      onPromptUpgrade = () => {},
      onNotify = () => {},
      onSiteUpdated = () => {},
    } = options;

    if (!site || !site.id) {
      containerEl.innerHTML = '';
      return;
    }

    const uiLang = (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';

    if (!site.companionActive) {
      containerEl.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;margin-bottom:1.2rem;">
            <strong style="font-size:1.45rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
            <span style="font-size:1.2rem;color:var(--text-muted);">${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}</span>
          </div>
          <div style="padding:1.2rem;background:var(--bg-surface-alt);border:1px solid var(--border-color);border-radius:var(--radius-md);font-size:1.3rem;color:var(--text-muted);">
            ${escapeHtml(t('companionHint', 'Connect OWPD Companion with an Application Password to view live updates.'))}
          </div>
        </div>
      `;
      return;
    }

    const st = getSiteState(site.id);
    const pluginsList = Array.isArray(site.pluginsUpdates) ? site.pluginsUpdates : [];
    const themesList = Array.isArray(site.themesUpdates) ? site.themesUpdates : [];
    const translationsList = Array.isArray(site.translationsUpdates) ? site.translationsUpdates : [];
    const hasCore = Boolean(site.coreUpdate);

    // Verwaiste Auswahlen bereinigen
    const validPluginTargets = new Set(pluginsList.map(resolvePluginTarget));
    for (const sel of Array.from(st.selectedPlugins)) {
      if (!validPluginTargets.has(sel)) st.selectedPlugins.delete(sel);
    }
    const validThemeSlugs = new Set(themesList.map((th) => String(th.slug || th.name || '')));
    for (const sel of Array.from(st.selectedThemes)) {
      if (!validThemeSlugs.has(sel)) st.selectedThemes.delete(sel);
    }

    const totalUpdates =
      (hasCore ? 1 : 0) +
      pluginsList.length +
      themesList.length +
      translationsList.length;

    const isBusy =
      st.updatingKeys.size > 0 ||
      Boolean(st.progress && (st.progress.phase === 'running' || st.progress.phase === 'syncing'));

    const progressHtml = renderLiveProgressHtml(st);

    // Alles aktuell
    if (totalUpdates === 0) {
      containerEl.innerHTML = `
        <div class="owpd-detail-card">
          <div class="owpd-upd-header">
            <div>
              <strong style="font-size:1.5rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
              <div style="font-size:1.2rem;color:var(--text-muted);margin-top:0.25rem;">
                ${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}
              </div>
            </div>
            <button type="button" class="owpd-btn owpd-btn--sm" id="updates-btn-refresh">
              ${escapeHtml(t('testStatusNow', 'Status jetzt testen'))}
            </button>
          </div>
          ${progressHtml}
          <div style="color:var(--success);font-size:1.35rem;font-weight:500;">
            ${escapeHtml(t('allUpToDateMsg', '✓ Alle Plugins, Themes und Core sind auf dem neuesten Stand.'))}
          </div>
        </div>
      `;
      bindRefreshButton(containerEl, site, onSiteUpdated);
      return;
    }

    // --- 1. WordPress Core Sektion ---
    let coreSectionHtml = '';
    if (hasCore) {
      const key = 'core:core';
      const updating = st.updatingKeys.has(key);
      const completed = st.completedKeys.has(key);
      const err = st.errorsByKey.get(key);
      coreSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionCore', 'WordPress Core'))}</span>
              <span class="owpd-badge owpd-badge--neutral">1</span>
            </h3>
          </div>
          <div class="owpd-upd-table">
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${completed ? 'is-done' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${renderIconBox('', FALLBACK_CORE_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">WordPress</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(site.wpVersion || '–')} → <strong style="color:var(--text-main);">${escapeHtml(site.newWpVersion || 'neu')}</strong>
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                ${renderRowActionContent(key, st, t('updBatchCore', 'WordPress aktualisieren'), isBusy ? 'disabled' : '')}
              </div>
            </div>
          </div>
        </section>
      `;
    }

    // --- 2. Plugins Sektion ---
    let pluginsSectionHtml = '';
    if (pluginsList.length > 0) {
      const selectedCount = st.selectedPlugins.size;
      const allChecked = hasPro && pluginsList.length > 0 && selectedCount === pluginsList.length;

      const groupBtnLabel =
        hasPro && selectedCount > 0 && selectedCount < pluginsList.length
          ? t('updBatchPluginsSelected', 'Ausgewählte Plugins aktualisieren ($1)', [selectedCount])
          : t('updBatchPluginsAll', 'Alle Plugins aktualisieren ($1)', [pluginsList.length]);

      const selectBar = (pos) =>
        hasPro
          ? `
            <div class="owpd-upd-selectbar owpd-upd-selectbar--${pos}">
              <label class="owpd-upd-check-label">
                <input type="checkbox" class="owpd-upd-check" data-upd-select-all="plugin" ${allChecked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
                <span>${escapeHtml(t('updSelectAll', 'Alle auswählen'))}</span>
              </label>
              <span style="font-family:var(--font-mono);font-size:1.1rem;">
                ${escapeHtml(t('updSelectedCount', '$1 / $2 ausgewählt', [selectedCount, pluginsList.length]))}
              </span>
            </div>
          `
          : '';

      const pluginRows = pluginsList
        .map((p) => {
          const target = resolvePluginTarget(p);
          const key = `plugin:${target}`;
          const updating = st.updatingKeys.has(key);
          const completed = st.completedKeys.has(key);
          const err = st.errorsByKey.get(key);
          const checked = st.selectedPlugins.has(target);
          const testedHint = p.tested
            ? ` · <span style="color:var(--text-faint);">${escapeHtml(t('updTestedWithWp', 'Kompatibel mit WP $1', [p.tested]))}</span>`
            : '';

          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${completed ? 'is-done' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${
                  hasPro
                    ? `<input type="checkbox" class="owpd-upd-check" data-upd-item-type="plugin" data-upd-item-target="${escapeHtml(target)}" ${checked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>`
                    : ''
                }
                ${renderIconBox(p.icon_url, FALLBACK_PLUGIN_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(p.name || p.slug)}</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(p.version || '–')} → <strong style="color:var(--text-main);">${escapeHtml(p.new_version || 'neu')}</strong>${testedHint}
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                ${renderRowActionContent(key, st, t('updActionSingle', 'Aktualisieren'), isBusy || !target ? 'disabled' : '')}
              </div>
            </div>
          `;
        })
        .join('');

      pluginsSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionPlugins', 'Plugins'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${pluginsList.length}</span>
            </h3>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              data-upd-batch-group="plugin"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(groupBtnLabel)}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
          <div class="owpd-upd-table">
            ${selectBar('top')}
            ${pluginRows}
            ${selectBar('bottom')}
          </div>
        </section>
      `;
    }

    // --- 3. Themes Sektion ---
    let themesSectionHtml = '';
    if (themesList.length > 0) {
      const selectedCount = st.selectedThemes.size;
      const allChecked = hasPro && themesList.length > 0 && selectedCount === themesList.length;

      const groupBtnLabel =
        hasPro && selectedCount > 0 && selectedCount < themesList.length
          ? t('updBatchThemesSelected', 'Ausgewählte Themes aktualisieren ($1)', [selectedCount])
          : t('updBatchThemesAll', 'Alle Themes aktualisieren ($1)', [themesList.length]);

      const selectBar = (pos) =>
        hasPro
          ? `
            <div class="owpd-upd-selectbar owpd-upd-selectbar--${pos}">
              <label class="owpd-upd-check-label">
                <input type="checkbox" class="owpd-upd-check" data-upd-select-all="theme" ${allChecked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
                <span>${escapeHtml(t('updSelectAll', 'Alle auswählen'))}</span>
              </label>
              <span style="font-family:var(--font-mono);font-size:1.1rem;">
                ${escapeHtml(t('updSelectedCount', '$1 / $2 ausgewählt', [selectedCount, themesList.length]))}
              </span>
            </div>
          `
          : '';

      const themeRows = themesList
        .map((th) => {
          const slug = String(th.slug || th.name || '');
          const key = `theme:${slug}`;
          const updating = st.updatingKeys.has(key);
          const completed = st.completedKeys.has(key);
          const err = st.errorsByKey.get(key);
          const checked = st.selectedThemes.has(slug);

          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${completed ? 'is-done' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${
                  hasPro
                    ? `<input type="checkbox" class="owpd-upd-check" data-upd-item-type="theme" data-upd-item-target="${escapeHtml(slug)}" ${checked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>`
                    : ''
                }
                ${renderIconBox(th.icon_url, FALLBACK_THEME_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(th.name || slug)}</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(th.version || '–')} → <strong style="color:var(--text-main);">${escapeHtml(th.new_version || 'neu')}</strong>
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                ${renderRowActionContent(key, st, t('updActionSingle', 'Aktualisieren'), isBusy || !slug ? 'disabled' : '')}
              </div>
            </div>
          `;
        })
        .join('');

      themesSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionThemes', 'Themes'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${themesList.length}</span>
            </h3>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              data-upd-batch-group="theme"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(groupBtnLabel)}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
          <div class="owpd-upd-table">
            ${selectBar('top')}
            ${themeRows}
            ${selectBar('bottom')}
          </div>
        </section>
      `;
    }

    // --- 4. Übersetzungen Sektion ---
    let translationsSectionHtml = '';
    if (translationsList.length > 0) {
      const key = 'translations:translations';
      const updating = st.updatingKeys.has(key);
      const completed = st.completedKeys.has(key);
      const err = st.errorsByKey.get(key);

      const trRows = translationsList
        .map((tr) => {
          const targetName = tr.slug ? `${tr.slug} (${tr.type || 'plugin'})` : 'WordPress Core';
          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${completed ? 'is-done' : ''}">
              <div class="owpd-upd-row__left">
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(targetName)}</div>
                  <div class="owpd-upd-row__meta">
                    [${escapeHtml(tr.language || '')}] → <strong style="color:var(--text-main);">${escapeHtml(tr.version || 'neu')}</strong>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join('');

      translationsSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionTranslations', 'Übersetzungen'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${translationsList.length}</span>
            </h3>
            ${renderRowActionContent(
              key,
              st,
              t('updBatchTranslations', 'Übersetzungen aktualisieren ($1)', [translationsList.length]),
              isBusy ? 'disabled' : ''
            )}
          </div>
          <div class="owpd-upd-table">
            ${trRows}
            ${err ? `<div style="padding:0.8rem 1.1rem;" class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
          </div>
        </section>
      `;
    }

    containerEl.innerHTML = `
      <div class="owpd-detail-card">
        <div class="owpd-upd-header">
          <div>
            <strong style="font-size:1.5rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
            <div style="font-size:1.2rem;color:var(--text-muted);margin-top:0.25rem;">
              ${escapeHtml(t('updCardSubtitle', 'Einzelne Updates sind im Free-Tarif enthalten · Mehrfachauswahl & Sammel-Updates ab OWPD Pro.'))}
              · ${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:0.8rem;flex-wrap:wrap;">
            <button type="button" class="owpd-btn owpd-btn--sm" id="updates-btn-refresh" ${isBusy ? 'disabled' : ''}>
              ${escapeHtml(t('testStatusNow', 'Status jetzt testen'))}
            </button>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              id="updates-btn-run-all"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(t('updBatchEverything', 'Alle $1 Updates ausführen', [totalUpdates]))}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
        </div>

        ${progressHtml}

        ${coreSectionHtml}
        ${pluginsSectionHtml}
        ${themesSectionHtml}
        ${translationsSectionHtml}
      </div>
    `;

    attachImageFallbacks(containerEl);
    bindRefreshButton(containerEl, site, onSiteUpdated);

    // Warteschlange mit Live-Fortschritt ausführen
    async function runQueue(tasks) {
      if (!tasks.length || isBusy) return;

      // owpd-companion selbst immer als allerletztes Update ausführen
      const sortedTasks = [...tasks].sort((a, b) => {
        const aSelf = a.type === 'plugin' && a.target.startsWith('owpd-companion/');
        const bSelf = b.type === 'plugin' && b.target.startsWith('owpd-companion/');
        if (aSelf === bSelf) return 0;
        return aSelf ? 1 : -1;
      });

      st.completedKeys.clear();
      st.queuedKeys.clear();
      sortedTasks.forEach((task) => {
        st.queuedKeys.add(`${task.type}:${task.target}`);
      });

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < sortedTasks.length; i++) {
        const task = sortedTasks[i];
        const key = `${task.type}:${task.target}`;

        st.queuedKeys.delete(key);
        st.errorsByKey.delete(key);
        st.updatingKeys.add(key);
        st.progress = {
          current: i + 1,
          total: sortedTasks.length,
          label: task.label || task.target,
          successCount,
          failCount,
          phase: 'running',
        };
        syncUnloadGuard();
        renderSection(containerEl, site, options);

        try {
          await executeSingleUpdateRequest(site, task.type, task.target);
          successCount++;
          st.completedKeys.add(key);
          if (task.type === 'plugin') st.selectedPlugins.delete(task.target);
          if (task.type === 'theme') st.selectedThemes.delete(task.target);
        } catch (err) {
          failCount++;
          st.errorsByKey.set(key, err.message || 'Update failed');
        } finally {
          st.updatingKeys.delete(key);
          st.progress = {
            current: i + 1,
            total: sortedTasks.length,
            label: task.label || task.target,
            successCount,
            failCount,
            phase: i + 1 < sortedTasks.length ? 'running' : (successCount > 0 ? 'syncing' : 'error'),
          };
          syncUnloadGuard();
          renderSection(containerEl, site, options);
        }
      }

      if (successCount > 0 && failCount === 0) {
        onNotify(t('updSuccessToast', '✓ $1 Update(s) erfolgreich installiert.', [successCount]), 'success');
      } else if (successCount > 0 && failCount > 0) {
        onNotify(t('updPartialErrorToast', '$1 aktualisiert, $2 fehlgeschlagen.', [successCount, failCount]), 'error');
      } else if (failCount > 0) {
        const firstErr = Array.from(st.errorsByKey.values())[0] || 'Update failed';
        onNotify(`✕ ${firstErr}`, 'error');
      }

      // Frischen Status & Security-Scan über background.js anstoßen
      if (successCount > 0 && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        try {
          const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
          st.completedKeys.clear();
          st.progress = {
            current: sortedTasks.length,
            total: sortedTasks.length,
            label: '',
            successCount,
            failCount,
            phase: failCount > 0 ? 'error' : 'done',
          };
          syncUnloadGuard();

          if (res && res.site) {
            onSiteUpdated(res.site);
          } else {
            renderSection(containerEl, site, options);
          }

          // Erfolgsmeldung nach 6 Sekunden sanft ausblenden
          setTimeout(() => {
            if (st.progress && (st.progress.phase === 'done' || st.progress.phase === 'error')) {
              st.progress = null;
              renderSection(containerEl, res?.site || site, options);
            }
          }, 6000);
        } catch (_) {
          st.progress = {
            current: sortedTasks.length,
            total: sortedTasks.length,
            label: '',
            successCount,
            failCount,
            phase: failCount > 0 ? 'error' : 'done',
          };
          syncUnloadGuard();
          renderSection(containerEl, site, options);
        }
      } else {
        syncUnloadGuard();
      }
    }

    // Einzel-Update Buttons (Free & Pro)
    containerEl.querySelectorAll('[data-upd-single-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.updSingleType;
        const target = btn.dataset.updSingleTarget;
        let label = target;

        if (type === 'core') {
          label = `WordPress ${site.newWpVersion || 'Core'}`;
        } else if (type === 'plugin') {
          const found = pluginsList.find((p) => resolvePluginTarget(p) === target);
          label = found ? (found.name || found.slug) : target;
        } else if (type === 'theme') {
          const found = themesList.find((th) => String(th.slug || th.name || '') === target);
          label = found ? (found.name || found.slug) : target;
        } else if (type === 'translations') {
          label = t('updSectionTranslations', 'Übersetzungen');
        }

        runQueue([{ type, target, label }]);
      });
    });

    // Gruppen-"Alle auswählen" Checkboxen (Pro)
    containerEl.querySelectorAll('[data-upd-select-all]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const groupType = cb.dataset.updSelectAll;
        if (groupType === 'plugin') {
          if (cb.checked) {
            pluginsList.forEach((p) => st.selectedPlugins.add(resolvePluginTarget(p)));
          } else {
            st.selectedPlugins.clear();
          }
        } else if (groupType === 'theme') {
          if (cb.checked) {
            themesList.forEach((th) => st.selectedThemes.add(String(th.slug || th.name || '')));
          } else {
            st.selectedThemes.clear();
          }
        }
        renderSection(containerEl, site, options);
      });
    });

    // Einzel-Checkboxen (Pro)
    containerEl.querySelectorAll('[data-upd-item-target]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const itemType = cb.dataset.updItemType;
        const target = cb.dataset.updItemTarget;
        const targetSet = itemType === 'plugin' ? st.selectedPlugins : st.selectedThemes;
        if (cb.checked) targetSet.add(target);
        else targetSet.delete(target);
        renderSection(containerEl, site, options);
      });
    });

    // Gruppen-Batch-Button ("Alle Plugins aktualisieren" / "Ausgewählte Plugins aktualisieren")
    containerEl.querySelectorAll('[data-upd-batch-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!hasPro) {
          onPromptUpgrade(t('updSectionPlugins', 'Sammel-Updates'), 'Pro');
          return;
        }
        const groupType = btn.dataset.updBatchGroup;
        if (groupType === 'plugin') {
          const chosen = st.selectedPlugins.size > 0
            ? pluginsList.filter((p) => st.selectedPlugins.has(resolvePluginTarget(p)))
            : pluginsList;
          runQueue(chosen.map((p) => ({
            type: 'plugin',
            target: resolvePluginTarget(p),
            label: p.name || p.slug,
          })));
        } else if (groupType === 'theme') {
          const chosen = st.selectedThemes.size > 0
            ? themesList.filter((th) => st.selectedThemes.has(String(th.slug || th.name || '')))
            : themesList;
          runQueue(chosen.map((th) => ({
            type: 'theme',
            target: String(th.slug || th.name || ''),
            label: th.name || th.slug,
          })));
        }
      });
    });

    // Globaler Button "Alle X Updates ausführen" (Pro)
    containerEl.querySelector('#updates-btn-run-all')?.addEventListener('click', () => {
      if (!hasPro) {
        onPromptUpgrade(t('pendingUpdatesTitle', 'Sammel-Updates'), 'Pro');
        return;
      }
      const allTasks = [];
      if (hasCore) {
        allTasks.push({
          type: 'core',
          target: 'core',
          label: `WordPress ${site.newWpVersion || 'Core'}`,
        });
      }
      pluginsList.forEach((p) => allTasks.push({
        type: 'plugin',
        target: resolvePluginTarget(p),
        label: p.name || p.slug,
      }));
      themesList.forEach((th) => allTasks.push({
        type: 'theme',
        target: String(th.slug || th.name || ''),
        label: th.name || th.slug,
      }));
      if (translationsList.length > 0) {
        allTasks.push({
          type: 'translations',
          target: 'translations',
          label: t('updSectionTranslations', 'Übersetzungen'),
        });
      }
      runQueue(allTasks);
    });
  }

  function bindRefreshButton(containerEl, site, onSiteUpdated) {
    containerEl.querySelector('#updates-btn-refresh')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
        if (res && res.site) {
          onSiteUpdated(res.site);
        }
      } finally {
        btn.disabled = false;
      }
    });
  }

  window.OWPDUpdater = {
    renderSection,
  };
})();

```


---
## File: `extension/manifest.json`
```json
{
  "manifest_version": 3,
  "name": "__MSG_extName__",
  "short_name": "OWPD",
  "version": "1.2.0",
  "version_name": "1.2.0",
  "default_locale": "en",
  "description": "__MSG_extDescription__",
  "permissions": [
    "storage",
    "sidePanel",
    "alarms",
    "tabs",
    "notifications"
  ],
  "host_permissions": [
    "https://owpd.olpo.de/*",
    "https://api.wpvulnerability.net/*"
  ],
  "optional_host_permissions": [
    "https://*/*",
    "http://localhost/*",
    "http://127.0.0.1/*",
    "http://*.local/*",
    "http://*.test/*"
  ],
  "icons": {
    "16": "icons/icon16.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  },
  "action": {
    "default_title": "__MSG_actionTitle__",
    "default_icon": {
      "16": "icons/icon16.png",
      "48": "icons/icon48.png",
      "128": "icons/icon128.png"
    }
  },
  "side_panel": {
    "default_path": "views/sidepanel.html"
  },
  "background": {
    "service_worker": "js/background.js"
  }
}

```


---
## File: `extension/views/dashboard.html`
```html
<!DOCTYPE html>
<html lang="de" data-theme="system" data-accent="carbon-orange">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OWPD – Dashboard</title>
  <link rel="stylesheet" href="../css/style.css">
</head>
<body>
  <div class="db-layout" id="db-layout">
    <!-- SIDEBAR -->
    <aside class="db-sidebar" id="db-sidebar">
      <div class="db-brand">
        <div class="db-brand__left">
          <svg class="owpd-logo" viewBox="0 0 32 32" aria-hidden="true">
            <defs>
              <linearGradient id="dbLogoGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="var(--logo-1)"></stop>
                <stop offset="100%" stop-color="var(--logo-2)"></stop>
              </linearGradient>
            </defs>
            <rect width="32" height="32" rx="8" fill="url(#dbLogoGrad)"></rect>
            <circle cx="14.5" cy="17.5" r="7.5" class="owpd-logo__line"></circle>
            <path d="M10.8 15.2 L12.8 20.2 L14.5 16.5 L16.2 20.2 L18.2 15.2" class="owpd-logo__line--w"></path>
            <circle cx="24" cy="8" r="2.6" class="owpd-logo__dot"></circle>
          </svg>
          <div class="db-brand__text">
            <div class="db-brand__title">OWPD</div>
            <div class="db-brand__sub">WordPressDock</div>
          </div>
        </div>
        <div class="db-brand__controls">
          <span class="owpd-badge owpd-badge--neutral db-sidebar__collapsible" id="db-plan-badge">Free</span>
          <button type="button" id="db-theme-toggle" class="owpd-btn owpd-btn--sm db-sidebar__collapsible" title="Switch theme">◐</button>
          <button type="button" id="db-sidebar-toggle" class="owpd-btn owpd-btn--sm db-sidebar__toggle" title="Sidebar ein-/ausklappen" aria-expanded="true">«</button>
        </div>
      </div>

      <nav class="db-nav" id="db-category-nav">
        <button class="db-nav__item db-nav__item--active" data-filter="all" data-i18n="navAll">All Installations</button>
        <button class="db-nav__item" data-filter="updates" data-i18n="navUpdates">With Updates</button>
        <button class="db-nav__item" data-filter="vulnerable" data-i18n="navVulnerable">With Vulnerabilities</button>
        <button class="db-nav__item" data-filter="offline" data-i18n="navOffline">Offline / Errors</button>
        <button class="db-nav__item" data-filter="settings" data-i18n="navSettings">Settings</button>
      </nav>

      <div class="db-sidebar__footer" style="margin-top: auto; display: flex; flex-direction: column; gap: 0.8rem;">
        <button id="db-export-btn" class="owpd-btn" data-i18n="exportJson">Export JSON</button>
        <label class="owpd-btn" style="cursor: pointer;">
          <span data-i18n="importJson">Import JSON</span>
          <input type="file" id="db-import-input" accept=".json" hidden>
        </label>
      </div>
    </aside>

    <!-- MAIN CONTENT -->
    <main class="db-main">
      <!-- SITES VIEW -->
      <div id="db-sites-view">
        <div class="db-topbar">
          <div style="flex: 1; max-width: 42rem;">
            <input type="search" id="db-search" class="owpd-input" data-i18n-placeholder="dashboardSearchPlaceholder">
          </div>
          <div style="display: flex; gap: 1rem;">
            <button id="db-check-all" class="owpd-btn" data-i18n="checkAllNow">↻ Check all now</button>
            <button id="db-add-btn" class="owpd-btn owpd-btn--primary" data-i18n="addNewSite">+ New WordPress Site</button>
          </div>
        </div>

        <section class="db-stats" id="db-stats"></section>
        <section class="db-grid" id="db-grid"></section>
      </div>

      <!-- DETAIL / EDIT VIEW -->
      <div id="db-detail-view" class="owpd-detail-view" hidden>
        <div class="owpd-detail-header">
          <div class="owpd-detail-header__top">
            <button type="button" id="db-detail-back" class="owpd-btn owpd-btn--sm" data-i18n="backToDashboard">← Zurück zur Übersicht</button>
            <div style="display: flex; gap: 0.8rem; flex-wrap: wrap;" id="detail-topbar-actions"></div>
          </div>

          <div class="owpd-detail-header__title-row">
            <h1 id="modal-title" class="owpd-detail-header__title">WordPress Installation</h1>
            <div id="modal-header-badges" class="owpd-detail-header__badges"></div>
          </div>
        </div>

        <div class="owpd-detail-workspace">
          <!-- SUB-NAVIGATION -->
          <aside class="owpd-detail-subnav" id="db-detail-subnav">
            <div class="owpd-detail-subnav__group">
              <div class="owpd-detail-subnav__heading" data-i18n="detailNavMonitor">Überwachen</div>
              <button type="button" class="owpd-detail-subnav__item is-active" data-detail-tab="overview">
                <span data-i18n="detailTabOverview">Übersicht</span>
              </button>
              <button type="button" class="owpd-detail-subnav__item" data-detail-tab="updates">
                <span data-i18n="detailTabUpdates">Updates</span>
                <span class="owpd-badge owpd-badge--neutral" id="subnav-badge-updates">0</span>
              </button>
              <button type="button" class="owpd-detail-subnav__item" data-detail-tab="security">
                <span data-i18n="detailTabSecurity">Sicherheit</span>
                <span class="owpd-badge owpd-badge--neutral" id="subnav-badge-security">0</span>
              </button>
            </div>

            <div class="owpd-detail-subnav__group">
              <div class="owpd-detail-subnav__heading" data-i18n="detailNavData">Daten und Dateien</div>
              <button type="button" class="owpd-detail-subnav__item" data-detail-tab="backups">
                <span data-i18n="detailTabBackups">Backups</span>
              </button>
              <button type="button" class="owpd-detail-subnav__item" data-detail-tab="files">
                <span data-i18n="detailTabFiles">Dateien</span>
              </button>
            </div>

            <div class="owpd-detail-subnav__group">
              <div class="owpd-detail-subnav__heading" data-i18n="detailNavConfig">Konfiguration</div>
              <button type="button" class="owpd-detail-subnav__item" data-detail-tab="settings">
                <span data-i18n="detailTabSettings">Einstellungen</span>
              </button>
            </div>
          </aside>

          <!-- CONTENT AREA (nutzt den kompletten verbleibenden vertikalen Raum) -->
          <div class="owpd-detail-content">
            <!-- TAB 1: ÜBERSICHT -->
            <section class="owpd-detail-tab-panel" data-detail-panel="overview">
              <div id="modal-overview-details" class="owpd-detail-fill"></div>
            </section>

            <!-- TAB 2: UPDATES -->
            <section class="owpd-detail-tab-panel" data-detail-panel="updates" hidden>
              <div id="modal-live-details" class="owpd-detail-fill"></div>
            </section>

            <!-- TAB 3: SICHERHEIT -->
            <section class="owpd-detail-tab-panel" data-detail-panel="security" hidden>
              <div id="modal-security-section" class="owpd-detail-fill"></div>
            </section>

            <!-- TAB 4: BACKUPS -->
            <section class="owpd-detail-tab-panel" data-detail-panel="backups" hidden>
              <div id="modal-backup-section" class="owpd-detail-fill"></div>
            </section>

            <!-- TAB 5: DATEIEN -->
            <section class="owpd-detail-tab-panel" data-detail-panel="files" hidden>
              <div id="modal-filemanager-section" class="owpd-detail-fill"></div>
            </section>

           <!-- TAB 6: EINSTELLUNGEN -->
            <section class="owpd-detail-tab-panel" data-detail-panel="settings" hidden>
              <div class="owpd-detail-panel owpd-detail-fill">
                <form id="site-form" class="owpd-form-grid">
                  <input type="hidden" id="field-id">

                  <!-- 1-CLICK PAIRING BOX -->
                  <div
                    class="owpd-form-group owpd-form-group--full"
                    id="owpd-pairing-box"
                    style="padding: 1.2rem 1.4rem; border: 1px dashed var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface-alt);"
                  >
                    <label for="field-pairing-code" style="display: flex; justify-content: space-between; align-items: center;">
                      <span>⚡ Quick-Pairing (OWPD Companion)</span>
                      <span style="font-size: 1.1rem; color: var(--text-muted); font-weight: 400;">Optional</span>
                    </label>
                    <div style="display: flex; gap: 0.8rem; margin-top: 0.6rem;">
                      <input
                        type="text"
                        id="field-pairing-code"
                        class="owpd-input"
                        placeholder="OWPD1:… Pairing-Code hier einfügen"
                        style="flex: 1; font-family: var(--font-mono); font-size: 1.2rem;"
                      >
                      <button type="button" id="btn-apply-pairing" class="owpd-btn owpd-btn--sm owpd-btn--primary">
                        Übernehmen
                      </button>
                    </div>
                  </div>

                  <div class="owpd-form-group">
                    <label for="field-name" data-i18n="labelName">Project / Site Name *</label>
                    <input type="text" id="field-name" class="owpd-input" data-i18n-placeholder="placeholderName" required>
                  </div>

                  <div class="owpd-form-group">
                    <label for="field-category" data-i18n="labelCategory">Category / Tag</label>
                    <input type="text" id="field-category" class="owpd-input" data-i18n-placeholder="placeholderCategory">
                  </div>

                  <div class="owpd-form-group owpd-form-group--full">
                    <label for="field-url" data-i18n="labelUrl">WordPress URL *</label>
                    <input type="url" id="field-url" class="owpd-input" placeholder="https://example.de" required>
                  </div>

                  <div class="owpd-form-group">
                    <label for="field-username" data-i18n="labelUsername">WP Username (for OWPD Companion)</label>
                    <input type="text" id="field-username" class="owpd-input" placeholder="admin">
                  </div>

                  <div class="owpd-form-group">
                    <label for="field-app-password" data-i18n="labelAppPassword">WordPress Application Password</label>
                    <input type="password" id="field-app-password" class="owpd-input" placeholder="xxxx xxxx xxxx xxxx xxxx xxxx">
                  </div>

                  <div class="owpd-form-group owpd-form-group--full">
                    <label for="field-notes" data-i18n="labelNotes">Notes</label>
                    <textarea id="field-notes" class="owpd-textarea" rows="3" data-i18n-placeholder="placeholderNotes"></textarea>
                  </div>

                  <div class="owpd-form-group--full" style="display: flex; justify-content: space-between; align-items: center; margin-top: 1rem;">
                    <button type="button" id="modal-delete-btn" class="owpd-btn owpd-btn--danger" data-i18n="deleteSite">Delete installation</button>
                    <div style="display: flex; gap: 1rem;">
                      <button type="button" id="modal-check-btn" class="owpd-btn" data-i18n="testStatusNow">Test status now</button>
                      <button type="submit" class="owpd-btn owpd-btn--primary" data-i18n="save">Save</button>
                    </div>
                  </div>
                </form>
              </div>
            </section>

      <!-- SETTINGS VIEW -->
      <div id="db-settings-view" hidden>
        <div class="db-topbar">
          <h1 style="margin: 0; font-size: 2rem; font-weight: 700;" data-i18n="settingsTitle">Appearance &amp; Settings</h1>
        </div>

        <div class="owpd-settings-panel">
          <!-- LICENSE & MEMBERSHIP SECTION -->
          <div class="owpd-settings-section">
            <h2 class="owpd-settings-section__title" data-i18n="settingsLicenseTitle">License &amp; Membership</h2>
            <div id="settings-license-status" style="margin-bottom: 1rem;"></div>

            <div style="display: flex; gap: 0.8rem; flex-wrap: wrap; align-items: center;">
              <input
                type="text"
                id="setting-license-key"
                class="owpd-input"
                data-i18n-placeholder="licensePlaceholder"
                placeholder="OWPD-XXXX-XXXX-XXXX-XXXX"
                style="flex: 1; min-width: 24rem; font-family: monospace; text-transform: uppercase;"
              >
              <button type="button" id="btn-activate-license" class="owpd-btn owpd-btn--primary" data-i18n="licenseActivateBtn">
                Activate
              </button>
              <button type="button" id="btn-revalidate-license" class="owpd-btn" data-i18n="licenseRefreshBtn" hidden>
                ↻ Refresh
              </button>
              <button type="button" id="btn-deactivate-license" class="owpd-btn owpd-btn--danger" data-i18n="licenseRemoveBtn" hidden>
                Remove
              </button>
            </div>
          </div>

          <div class="owpd-settings-section">
            <h2 class="owpd-settings-section__title" data-i18n="settingsThemeMode">Color Mode</h2>
            <div class="owpd-segmented" id="settings-theme-group">
              <button type="button" class="owpd-segmented__btn" data-theme-choice="system" data-i18n="theme_system">System</button>
              <button type="button" class="owpd-segmented__btn" data-theme-choice="light" data-i18n="theme_light">Light</button>
              <button type="button" class="owpd-segmented__btn" data-theme-choice="dark" data-i18n="theme_dark">Dark</button>
            </div>
          </div>

          <div class="owpd-settings-section">
            <h2 class="owpd-settings-section__title" data-i18n="settingsAccentColor">Primary Accent Color</h2>
            <div class="owpd-swatch-grid" id="settings-accent-grid"></div>
          </div>

          <div class="owpd-settings-section">
            <h2 class="owpd-settings-section__title" data-i18n="settingsNotifications">Desktop Notifications</h2>
            <div class="owpd-toggle-list">
              <label class="owpd-toggle-row">
                <div>
                  <div class="owpd-toggle-row__title" data-i18n="notifyOfflineLabel">Alert when a site goes offline</div>
                  <div class="owpd-toggle-row__desc" data-i18n="notifyOfflineDesc">Triggers a system notification if a site becomes unreachable or returns an error.</div>
                </div>
                <input type="checkbox" id="setting-notify-offline" class="owpd-switch" checked>
              </label>

              <label class="owpd-toggle-row">
                <div>
                  <div class="owpd-toggle-row__title" data-i18n="notifyUpdatesLabel">Alert on new available updates</div>
                  <div class="owpd-toggle-row__desc" data-i18n="notifyUpdatesDesc">Shows the number of pending core, plugin, or theme updates.</div>
                </div>
                <input type="checkbox" id="setting-notify-updates" class="owpd-switch" checked>
              </label>
            </div>

            <div style="margin-top: 1.2rem; display: flex; justify-content: flex-end;">
              <button type="button" id="btn-test-notification" class="owpd-btn owpd-btn--sm" data-i18n="testNotificationBtn">
                Send test notification
              </button>
            </div>
          </div>

          <!-- ABOUT, LICENSE & LEGAL FOOTER -->
          <footer class="owpd-settings-footer" style="margin-top: 1.6rem; padding-top: 1.4rem; border-top: 1px dashed var(--border-color); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; font-size: 1.2rem; color: var(--text-muted);">
            <div style="display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
              <strong style="color: inherit;">OWPD</strong>
              <span style="font-family: var(--font-mono);">v1.0.0</span>
              <span>·</span>
              <span>© 2026 <a href="https://olpo.de" target="_blank" rel="noopener" style="color: inherit; text-decoration: underline;">Ole Poetter</a></span>
              <span>·</span>
              <span data-i18n="footerLicenseNote">MIT License (Companion: GPL-2.0+)</span>
            </div>

            <nav aria-label="Legal & Info" style="display: flex; align-items: center; gap: 1.2rem; flex-wrap: wrap;">
              <a href="https://owpd.olpo.de/terms" target="_blank" rel="noopener" data-i18n="footerTerms" style="color: inherit; text-decoration: underline;">AGB / EULA</a>
              <a href="https://owpd.olpo.de/privacy" target="_blank" rel="noopener" data-i18n="footerPrivacy" style="color: inherit; text-decoration: underline;">Datenschutz</a>
              <a href="https://owpd.olpo.de/imprint" target="_blank" rel="noopener" data-i18n="footerImprint" style="color: inherit; text-decoration: underline;">Impressum</a>
            </nav>
          </footer>
        </div>
      </div>
    </main>
  </div>

  <script src="../js/i18n.js"></script>
  <script src="../js/themes.js"></script>
  <script src="../js/license.js"></script>
  <script src="../js/backup.js"></script>
  <script src="../js/filemanager.js"></script>
  <script src="../js/updater.js"></script>
  <script src="../js/dashboard.js"></script>
</body>
</html>

```


---
## File: `extension/views/sidepanel.html`
```html
<!--
- OWPD - Olpo's WordPressDock
- Description: Lightweight multi-site dashboard and companion for WordPress.
- Version: 0.6.2-beta
- Author: Ole Poetter
- Author URI: https://olpo.de
-->

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>OWPD – Olpo's WordPressDock</title>
  <link rel="stylesheet" href="../css/style.css">
  <script src="../js/themes.js"></script>
</head>
<body class="sp-body">
  <header class="sp-header">
    <div class="sp-header__brand-wrap">
      <svg class="owpd-logo" viewBox="0 0 32 32" aria-hidden="true">
        <defs>
          <linearGradient id="spLogoGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="var(--logo-1)"/>
            <stop offset="100%" stop-color="var(--logo-2)"/>
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill="url(#spLogoGrad)"/>
        <circle cx="14.5" cy="17.5" r="7.5" class="owpd-logo__line"/>
        <path d="M10.8 15.2 L12.8 20.2 L14.5 16.5 L16.2 20.2 L18.2 15.2" class="owpd-logo__line--w"/>
        <circle cx="24" cy="8" r="2.6" class="owpd-logo__dot"/>
      </svg>
      <h1 class="sp-header__brand">
        OWPD
        <span class="sp-header__tag">WordPressDock</span>
        <span id="sp-plan-badge" class="sp-header__tag">Free</span>
      </h1>
    </div>
    <div class="sp-header__actions">
      <button id="sp-theme-toggle" class="owpd-btn owpd-btn--sm" data-i18n-title="toggleTheme">◐</button>
      <button id="sp-refresh-btn" class="owpd-btn owpd-btn--sm" data-i18n-title="refreshAll">↻</button>
      <button id="sp-open-dashboard" class="owpd-btn owpd-btn--primary owpd-btn--sm" data-i18n="openDashboard">Dashboard ↗</button>
    </div>
  </header>

  <div class="sp-toolbar">
    <input type="search" id="sp-search" class="owpd-input" data-i18n-placeholder="searchPlaceholder">
  </div>

  <div id="sp-active-tab-box"></div>

  <main id="sp-sites-list" class="sp-list"></main>

  <script src="../js/i18n.js"></script>
  <script src="../js/license.js"></script>
  <script src="../js/sidepanel.js"></script>
</body>
</html>

```
