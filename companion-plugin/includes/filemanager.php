<?php
/**
 * OWPD Companion Module: File Manager & Code Editor with Auto-Rollback
  * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 0.6.4-beta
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
