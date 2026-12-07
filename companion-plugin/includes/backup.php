<?php
/**
 * OWPD Companion – Backup Module (Database .sql.gz & Chunked Files .zip)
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
