<?php

header('Content-Type: application/json');
echo json_encode([
    'https' => ($_SERVER['HTTPS'] ?? '') === 'on',
    'modes' => xdebug_info('mode'),
    'jit' => ini_get('opcache.jit'),
    'checksFiles' => (bool) ini_get('opcache.validate_timestamps'),
]);
