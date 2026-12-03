<?php
/**
 * OWPD Companion – Backup Module (Database .sql.gz & Chunked Files .zip)
 * Version: 0.6.2-beta
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('rest_api_init', function () {
    register_rest_route('owpd/v1', '/backup/db', [
        'methods'             => 'POST',
        'callback'            => 'owpd_rest_backup_db',
        'permission_callback' => 'owpd_rest_verify_admin',
    ]);

    register_rest_route('owpd/v1', '/backup/files/init', [
        'methods'             => 'POST',
        'callback'            => 'owpd_rest_backup_files_init',
        'permission_callback' => 'owpd_rest_verify_admin',
    ]);

    register_rest_route('owpd/v1', '/backup/files/step', [
        'methods'             => 'POST',
        'callback'            => 'owpd_rest_backup_files_step',
        'permission_callback' => 'owpd_rest_verify_admin',
    ]);

    register_rest_route('owpd/v1', '/backup/download', [
        'methods'             => 'GET',
        'callback'            => 'owpd_rest_backup_download',
        'permission_callback' => 'owpd_rest_verify_admin',
    ]);
});

/**
 * Liefert ein zuverlässiges, geschütztes Backup-Verzeichnis unter wp-content/uploads/owpd-backups/
 * und bereinigt alte temporäre Dateien (> 30 Minuten).
 */
function owpd_backup_get_dir() {
    $uploads = wp_upload_dir();
    $dir = trailingslashit($uploads['basedir']) . 'owpd-backups';

    if (!file_exists($dir)) {
        wp_mkdir_p($dir);
    }

    $htaccess = $dir . '/.htaccess';
    if (!file_exists($htaccess)) {
        @file_put_contents($htaccess, "Order deny,allow\nDeny from all\n");
    }

    $index = $dir . '/index.php';
    if (!file_exists($index)) {
        @file_put_contents($index, "<?php // Silence is golden.\n");
    }

    // Garbage Collection: Dateien älter als 30 Minuten entfernen
    $cutoff = time() - 1800;
    foreach (glob($dir . '/owpd-*') ?: [] as $old_file) {
        if (is_file($old_file) && @filemtime($old_file) < $cutoff) {
            @unlink($old_file);
        }
    }

    return $dir;
}

/**
 * Erzeugt einen sauberen, URL-sicheren Host-Slug (ohne Punkte).
 */
function owpd_backup_site_slug() {
    $host = parse_url(home_url(), PHP_URL_HOST) ?: 'site';
    $slug = preg_replace('/[^a-zA-Z0-9_-]+/', '-', $host);
    return trim($slug, '-') ?: 'site';
}

/**
 * 1) Datenbank-Dump als .sql.gz erstellen
 */
function owpd_rest_backup_db(WP_REST_Request $request) {
    global $wpdb;

    if (!function_exists('gzopen')) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'PHP zlib/gzopen extension is not available on this server.',
        ], 500);
    }

    @set_time_limit(300);

    $dir      = owpd_backup_get_dir();
    $slug     = owpd_backup_site_slug();
    $token    = wp_generate_password(12, false, false);
    $filename = sprintf('owpd-db-%s-%s-%s.sql.gz', $slug, gmdate('Y-m-d_H-i-s'), $token);
    $filepath = $dir . '/' . $filename;

    $gz = @gzopen($filepath, 'wb6');
    if (!$gz) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Could not create backup file in ' . $dir,
        ], 500);
    }

    $header  = "-- OWPD Database Backup\n";
    $header .= "-- Site: " . home_url() . "\n";
    $header .= "-- Generated: " . gmdate('c') . "\n\n";
    $header .= "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n";
    gzwrite($gz, $header);

    $tables = $wpdb->get_col('SHOW TABLES');
    foreach ($tables as $table) {
        $escaped_table = str_replace('`', '``', $table);
        gzwrite($gz, "DROP TABLE IF EXISTS `{$escaped_table}`;\n");

        $create_row = $wpdb->get_row("SHOW CREATE TABLE `{$escaped_table}`", ARRAY_N);
        if ($create_row && isset($create_row[1])) {
            gzwrite($gz, $create_row[1] . ";\n\n");
        }

        $offset = 0;
        $limit  = 500;
        while (true) {
            $rows = $wpdb->get_results(
                $wpdb->prepare("SELECT * FROM `{$escaped_table}` LIMIT %d OFFSET %d", $limit, $offset),
                ARRAY_A
            );
            if (empty($rows)) {
                break;
            }

            $columns = array_keys($rows[0]);
            $col_list = '`' . implode('`, `', array_map(function ($c) {
                return str_replace('`', '``', $c);
            }, $columns)) . '`';

            $values_sql = [];
            foreach ($rows as $row) {
                $vals = [];
                foreach ($row as $val) {
                    if ($val === null) {
                        $vals[] = 'NULL';
                    } elseif (is_numeric($val) && !preg_match('/^0\d+/', (string) $val)) {
                        $vals[] = $val;
                    } else {
                        $vals[] = "'" . esc_sql($val) . "'";
                    }
                }
                $values_sql[] = '(' . implode(', ', $vals) . ')';
            }

            gzwrite($gz, "INSERT INTO `{$escaped_table}` ({$col_list}) VALUES\n" . implode(",\n", $values_sql) . ";\n");
            $offset += $limit;

            if (count($rows) < $limit) {
                break;
            }
        }

        gzwrite($gz, "\n");
    }

    gzwrite($gz, "SET FOREIGN_KEY_CHECKS = 1;\n");
    gzclose($gz);

    if (!file_exists($filepath) || filesize($filepath) === 0) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Generated database dump is empty.',
        ], 500);
    }

    return new WP_REST_Response([
        'ok'   => true,
        'file' => $filename,
        'size' => filesize($filepath),
    ], 200);
}

/**
 * 2) Files-Backup: Dateiliste inventarisieren
 */
function owpd_rest_backup_files_init(WP_REST_Request $request) {
    if (!class_exists('ZipArchive')) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'PHP ZipArchive extension is not available on this server.',
        ], 500);
    }

    @set_time_limit(120);

    $dir      = owpd_backup_get_dir();
    $slug     = owpd_backup_site_slug();
    $job_id   = wp_generate_password(16, false, false);
    $token    = wp_generate_password(10, false, false);
    $zip_name = sprintf('owpd-files-%s-%s-%s.zip', $slug, gmdate('Y-m-d_H-i-s'), $token);
    $zip_path = $dir . '/' . $zip_name;
    $manifest = $dir . '/owpd-job-' . $job_id . '.json';

    $files = [];
    $abspath = wp_normalize_path(ABSPATH);
    $wp_content = wp_normalize_path(WP_CONTENT_DIR);

    // wp-config.php sichern (falls im ABSPATH oder eine Ebene darüber)
    if (file_exists($abspath . 'wp-config.php')) {
        $files[] = [
            'abs' => $abspath . 'wp-config.php',
            'rel' => 'wp-config.php',
        ];
    } elseif (file_exists(dirname(rtrim($abspath, '/')) . '/wp-config.php')) {
        $files[] = [
            'abs' => dirname(rtrim($abspath, '/')) . '/wp-config.php',
            'rel' => 'wp-config.php',
        ];
    }

    // Verzeichnisse, die im Backup ausgeschlossen werden (Caches, andere Backup-Plugins, eigene Temp-Backups)
    $excluded_segments = [
        '/owpd-backups/',
        '/wp-content/cache/',
        '/wp-content/litespeed/',
        '/wp-content/w3tc-config/',
        '/wp-content/updraft/',
        '/wp-content/ai1wm-backups/',
        '/wp-content/backups-dup-lite/',
        '/wp-content/backups-dup-pro/',
        '/.git/',
        '/node_modules/',
    ];

    if (is_dir($wp_content)) {
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($wp_content, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::LEAVES_ONLY
        );

        foreach ($iterator as $file_info) {
            if (!$file_info->isFile() || !$file_info->isReadable()) {
                continue;
            }

            $full_path = wp_normalize_path($file_info->getPathname());

            $skip = false;
            foreach ($excluded_segments as $seg) {
                if (strpos($full_path, $seg) !== false) {
                    $skip = true;
                    break;
                }
            }
            if ($skip) {
                continue;
            }

            $rel_path = 'wp-content/' . ltrim(substr($full_path, strlen($wp_content)), '/');
            $files[] = [
                'abs' => $full_path,
                'rel' => $rel_path,
            ];
        }
    }

    $job_data = [
        'zipName'   => $zip_name,
        'zipPath'   => $zip_path,
        'total'     => count($files),
        'processed' => 0,
        'files'     => $files,
    ];

    file_put_contents($manifest, wp_json_encode($job_data));

    return new WP_REST_Response([
        'ok'    => true,
        'jobId' => $job_id,
        'total' => count($files),
    ], 200);
}

/**
 * 3) Files-Backup: Performantes Chunked-Zipping (7.5s Zeitbudget / 1000 Dateien + CM_STORE für Medien)
 */
function owpd_rest_backup_files_step(WP_REST_Request $request) {
    $params = $request->get_json_params();
    $job_id = isset($params['jobId']) ? preg_replace('/[^a-zA-Z0-9]/', '', $params['jobId']) : '';

    if (empty($job_id)) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Missing jobId.',
        ], 400);
    }

    $dir      = owpd_backup_get_dir();
    $manifest = $dir . '/owpd-job-' . $job_id . '.json';

    if (!file_exists($manifest)) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Backup job not found or expired.',
        ], 404);
    }

    @set_time_limit(60);

    $job = json_decode(file_get_contents($manifest), true);
    if (!is_array($job)) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Corrupted backup manifest.',
        ], 500);
    }

    $zip = new ZipArchive();
    $flags = ($job['processed'] === 0) ? (ZipArchive::CREATE | ZipArchive::OVERWRITE) : ZipArchive::CREATE;
    if ($zip->open($job['zipPath'], $flags) !== true) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Unable to open ZIP archive.',
        ], 500);
    }

    // Bereits komprimierte Formate ohne CPU-Overhead speichern (CM_STORE)
    $no_compress_exts = [
        'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif',
        'mp4', 'webm', 'mov', 'mp3', 'ogg', 'wav',
        'zip', 'gz', 'tar', '7z', 'rar', 'pdf', 'woff', 'woff2'
    ];

    $start_time  = microtime(true);
    $time_budget = 7.5;
    $max_batch   = 1000;
    $count_batch = 0;

    $total     = (int) $job['total'];
    $processed = (int) $job['processed'];
    $files     = $job['files'];

    while ($processed < $total) {
        $entry = $files[$processed];
        $abs   = $entry['abs'];
        $rel   = $entry['rel'];

        if (is_file($abs) && is_readable($abs)) {
            if ($zip->addFile($abs, $rel)) {
                $ext = strtolower(pathinfo($rel, PATHINFO_EXTENSION));
                if (in_array($ext, $no_compress_exts, true) && method_exists($zip, 'setCompressionName')) {
                    $zip->setCompressionName($rel, ZipArchive::CM_STORE);
                }
            }
        }

        $processed++;
        $count_batch++;

        if ($count_batch >= $max_batch || (microtime(true) - $start_time) >= $time_budget) {
            break;
        }
    }

    $zip->close();

    $done = ($processed >= $total);
    if ($done) {
        @unlink($manifest);
        $final_size = file_exists($job['zipPath']) ? filesize($job['zipPath']) : 0;

        return new WP_REST_Response([
            'ok'        => true,
            'done'      => true,
            'processed' => $processed,
            'total'     => $total,
            'file'      => $job['zipName'],
            'size'      => $final_size,
        ], 200);
    }

    $job['processed'] = $processed;
    file_put_contents($manifest, wp_json_encode($job));

    return new WP_REST_Response([
        'ok'        => true,
        'done'      => false,
        'processed' => $processed,
        'total'     => $total,
    ], 200);
}

/**
 * 4) Sicheres Streaming des Backup-Archivs + anschließendes Cleanup auf dem Server
 */
function owpd_rest_backup_download(WP_REST_Request $request) {
    $raw_file = (string) $request->get_param('file');
    $filename = basename($raw_file);

    // Striktes Whitelist-Pattern: nur owpd-db-...sql.gz oder owpd-files-...zip
    if (!preg_match('/^owpd-(db|files)-[a-zA-Z0-9_.-]+\.(sql\.gz|zip)$/', $filename)) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Invalid backup filename.',
        ], 400);
    }

    $dir      = owpd_backup_get_dir();
    $filepath = $dir . '/' . $filename;

    if (!file_exists($filepath) || !is_readable($filepath)) {
        return new WP_REST_Response([
            'ok'      => false,
            'message' => 'Backup file not found on server.',
        ], 404);
    }

    $filesize = filesize($filepath);
    $mime     = (substr($filename, -4) === '.zip') ? 'application/zip' : 'application/gzip';

    @set_time_limit(300);
    @ignore_user_abort(true);

    while (ob_get_level() > 0) {
        @ob_end_clean();
    }

    header('Content-Type: ' . $mime);
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    header('Content-Length: ' . $filesize);
    header('X-OWPD-File-Size: ' . $filesize);
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');

    $fp = fopen($filepath, 'rb');
    if ($fp) {
        while (!feof($fp)) {
            echo fread($fp, 1048576); // 1 MB Chunks
            flush();
        }
        fclose($fp);
    }

    // Nach vollständigem Stream-Transfer vom Server löschen
    @unlink($filepath);
    exit;
}
