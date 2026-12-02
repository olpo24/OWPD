<?php
/**
 * OWPD Companion - Database & Chunked Files Backup Module
 * Version: 0.5.5-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/backup/db', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_db',
		'permission_callback' => 'owpd_check_admin_permission',
	) );

	register_rest_route( 'owpd/v1', '/backup/files/init', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_files_init',
		'permission_callback' => 'owpd_check_admin_permission',
	) );

	register_rest_route( 'owpd/v1', '/backup/files/step', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_backup_files_step',
		'permission_callback' => 'owpd_check_admin_permission',
	) );

	register_rest_route( 'owpd/v1', '/backup/download', array(
		'methods'             => 'GET',
		'callback'            => 'owpd_rest_backup_download',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

/**
 * Erstellt ein geschütztes temporäres Backup-Verzeichnis und bereinigt Dateien älter als 2 Std.
 */
function owpd_get_backup_dir() {
	$upload_dir = wp_upload_dir();
	$backup_dir = trailingslashit( $upload_dir['basedir'] ) . 'owpd-tmp-backups';

	if ( ! file_exists( $backup_dir ) ) {
		wp_mkdir_p( $backup_dir );
	}

	$htaccess = $backup_dir . '/.htaccess';
	if ( ! file_exists( $htaccess ) ) {
		@file_put_contents( $htaccess, "Order deny,allow\nDeny from all\n<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n" );
	}

	$index_php = $backup_dir . '/index.php';
	if ( ! file_exists( $index_php ) ) {
		@file_put_contents( $index_php, "<?php // Silence is golden.\n" );
	}

	foreach ( glob( $backup_dir . '/*' ) as $file ) {
		$base = basename( $file );
		if ( '.htaccess' === $base || 'index.php' === $base ) {
			continue;
		}
		if ( is_file( $file ) && ( time() - filemtime( $file ) ) > 7200 ) {
			@unlink( $file );
		}
	}

	return $backup_dir;
}

/**
 * 1. Datenbank-Backup als komprimierte .sql.gz-Datei erzeugen.
 */
function owpd_rest_backup_db() {
	global $wpdb;

	if ( function_exists( 'set_time_limit' ) ) {
		@set_time_limit( 300 );
	}

	$backup_dir = owpd_get_backup_dir();
	$domain     = sanitize_file_name( parse_url( home_url(), PHP_URL_HOST ) ?: 'wordpress' );
	$timestamp  = gmdate( 'Y-m-d_H-i-s' );
	$random     = wp_generate_password( 12, false );
	$filename   = "owpd-db-{$domain}-{$timestamp}-{$random}.sql.gz";
	$filepath   = $backup_dir . '/' . $filename;

	$gz = @gzopen( $filepath, 'wb6' );
	if ( ! $gz ) {
		return new WP_Error( 'owpd_gz_failed', 'Could not create compressed backup file.', array( 'status' => 500 ) );
	}

	$header  = "-- OWPD Database Backup\n";
	$header .= '-- Site: ' . home_url() . "\n";
	$header .= '-- Date (UTC): ' . gmdate( 'Y-m-d H:i:s' ) . "\n";
	$header .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n";
	gzwrite( $gz, $header );

	$tables = $wpdb->get_col( 'SHOW TABLES' );
	foreach ( $tables as $table ) {
		$escaped_table = esc_sql( $table );
		gzwrite( $gz, "DROP TABLE IF EXISTS `{$escaped_table}`;\n" );

		$create_row = $wpdb->get_row( "SHOW CREATE TABLE `{$escaped_table}`", ARRAY_N );
		if ( ! empty( $create_row[1] ) ) {
			gzwrite( $gz, $create_row[1] . ";\n\n" );
		}

		$offset     = 0;
		$batch_size = 500;

		while ( true ) {
			$rows = $wpdb->get_results( "SELECT * FROM `{$escaped_table}` LIMIT {$offset}, {$batch_size}", ARRAY_A );
			if ( empty( $rows ) ) {
				break;
			}

			foreach ( $rows as $row ) {
				$values = array();
				foreach ( $row as $val ) {
					$values[] = is_null( $val ) ? 'NULL' : "'" . esc_sql( $val ) . "'";
				}
				gzwrite( $gz, "INSERT INTO `{$escaped_table}` VALUES (" . implode( ', ', $values ) . ");\n" );
			}

			$offset += $batch_size;
			if ( count( $rows ) < $batch_size ) {
				break;
			}
		}
		gzwrite( $gz, "\n" );
	}

	gzwrite( $gz, "SET FOREIGN_KEY_CHECKS = 1;\n" );
	gzclose( $gz );

	return rest_ensure_response( array(
		'ok'     => true,
		'file'   => $filename,
		'size'   => file_exists( $filepath ) ? filesize( $filepath ) : 0,
		'tables' => count( $tables ),
	) );
}

/**
 * 2a. Files-Backup initialisieren (Dateiliste von wp-content + wp-config.php erfassen).
 */
function owpd_rest_backup_files_init() {
	if ( ! class_exists( 'ZipArchive' ) ) {
		return new WP_Error( 'owpd_no_zip', 'PHP ZipArchive extension is not enabled on this server.', array( 'status' => 500 ) );
	}

	$backup_dir = owpd_get_backup_dir();
	$domain     = sanitize_file_name( parse_url( home_url(), PHP_URL_HOST ) ?: 'wordpress' );
	$timestamp  = gmdate( 'Y-m-d_H-i-s' );
	$job_id     = wp_generate_password( 16, false );
	$zip_name   = "owpd-files-{$domain}-{$timestamp}-{$job_id}.zip";
	$zip_path   = $backup_dir . '/' . $zip_name;
	$manifest   = $backup_dir . "/manifest-{$job_id}.json";

	$root_dir      = WP_CONTENT_DIR;
	$files         = array();
	$excluded_dirs = array(
		'owpd-tmp-backups',
		'cache',
		'w3tc-cache',
		'litespeed',
		'wp-rocket-config',
		'ai1wm-backups',
		'updraft',
	);

	$iterator = new RecursiveIteratorIterator(
		new RecursiveCallbackFilterIterator(
			new RecursiveDirectoryIterator( $root_dir, FilesystemIterator::SKIP_DOTS ),
			function ( $current ) use ( $excluded_dirs ) {
				if ( $current->isDir() && in_array( $current->getFilename(), $excluded_dirs, true ) ) {
					return false;
				}
				return true;
			}
		),
		RecursiveIteratorIterator::LEAVES_ONLY
	);

	$root_len = strlen( trailingslashit( $root_dir ) );
	foreach ( $iterator as $file ) {
		if ( $file->isFile() && $file->isReadable() ) {
			$full_path = $file->getPathname();
			$rel_path  = 'wp-content/' . str_replace( '\\', '/', substr( $full_path, $root_len ) );
			$files[]   = array(
				'abs' => $full_path,
				'rel' => $rel_path,
			);
		}
	}

	$wp_config = ABSPATH . 'wp-config.php';
	if ( file_exists( $wp_config ) && is_readable( $wp_config ) ) {
		$files[] = array(
			'abs' => $wp_config,
			'rel' => 'wp-config.php',
		);
	}

	file_put_contents( $manifest, wp_json_encode( array(
		'zip_name' => $zip_name,
		'zip_path' => $zip_path,
		'total'    => count( $files ),
		'index'    => 0,
		'files'    => $files,
	) ) );

	return rest_ensure_response( array(
		'ok'    => true,
		'jobId' => $job_id,
		'total' => count( $files ),
	) );
}

/**
 * 2b. Files-Backup schrittweise packen (max. 4 Sekunden / 250 Dateien pro Request).
 */
function owpd_rest_backup_files_step( WP_REST_Request $request ) {
	$job_id = preg_replace( '/[^a-zA-Z0-9]/', '', (string) $request->get_param( 'jobId' ) );
	if ( empty( $job_id ) ) {
		return new WP_Error( 'owpd_invalid_job', 'Missing jobId.', array( 'status' => 400 ) );
	}

	$backup_dir = owpd_get_backup_dir();
	$manifest   = $backup_dir . "/manifest-{$job_id}.json";

	if ( ! file_exists( $manifest ) ) {
		return new WP_Error( 'owpd_job_not_found', 'Backup job expired or not found.', array( 'status' => 404 ) );
	}

	$job   = json_decode( file_get_contents( $manifest ), true );
	$zip   = new ZipArchive();
	$flags = ( 0 === (int) $job['index'] ) ? ( ZipArchive::CREATE | ZipArchive::OVERWRITE ) : ZipArchive::CREATE;

	if ( true !== $zip->open( $job['zip_path'], $flags ) ) {
		return new WP_Error( 'owpd_zip_open_failed', 'Could not open ZIP archive.', array( 'status' => 500 ) );
	}

	$start_time    = microtime( true );
	$total         = (int) $job['total'];
	$index         = (int) $job['index'];
	$files_in_step = 0;

	while ( $index < $total ) {
		$item = $job['files'][ $index ];
		if ( file_exists( $item['abs'] ) && is_readable( $item['abs'] ) ) {
			$zip->addFile( $item['abs'], $item['rel'] );
		}
		$index++;
		$files_in_step++;

		if ( ( microtime( true ) - $start_time ) >= 4.0 || $files_in_step >= 250 ) {
			break;
		}
	}

	$zip->close();

	if ( $index >= $total ) {
		@unlink( $manifest );
		return rest_ensure_response( array(
			'ok'        => true,
			'done'      => true,
			'processed' => $index,
			'total'     => $total,
			'file'      => $job['zip_name'],
			'size'      => file_exists( $job['zip_path'] ) ? filesize( $job['zip_path'] ) : 0,
		) );
	}

	$job['index'] = $index;
	file_put_contents( $manifest, wp_json_encode( $job ) );

	return rest_ensure_response( array(
		'ok'        => true,
		'done'      => false,
		'processed' => $index,
		'total'     => $total,
	) );
}

/**
 * 3. Backup-Datei authentifiziert streamen und danach sofort vom Server löschen.
 */
function owpd_rest_backup_download( WP_REST_Request $request ) {
	$file = basename( sanitize_file_name( (string) $request->get_param( 'file' ) ) );
	if ( empty( $file ) || 0 !== strpos( $file, 'owpd-' ) ) {
		return new WP_Error( 'owpd_invalid_file', 'Invalid backup filename.', array( 'status' => 400 ) );
	}

	$backup_dir = owpd_get_backup_dir();
	$filepath   = $backup_dir . '/' . $file;

	if ( ! file_exists( $filepath ) || ! is_file( $filepath ) ) {
		return new WP_Error( 'owpd_file_missing', 'Backup file not found.', array( 'status' => 404 ) );
	}

	while ( ob_get_level() ) {
		ob_end_clean();
	}

	$mime = ( '.gz' === substr( $file, -3 ) ) ? 'application/gzip' : 'application/zip';

	header( 'Content-Description: File Transfer' );
	header( 'Content-Type: ' . $mime );
	header( 'Content-Disposition: attachment; filename="' . $file . '"' );
	header( 'Content-Length: ' . filesize( $filepath ) );
	header( 'Cache-Control: no-store, no-cache, must-revalidate' );

	readfile( $filepath );
	@unlink( $filepath );
	exit;
}
