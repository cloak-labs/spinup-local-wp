<?php

function allocate(int $depth): int {
    $chunk = str_repeat('x', 4096);
    return strlen($chunk) + ($depth ? allocate($depth - 1) : 0);
}
if (isset($_GET['depth'])) {
    allocate(max(0, min(8, (int) $_GET['depth'])));
}

header('Content-Type: application/json');
echo json_encode([
    'https' => ($_SERVER['HTTPS'] ?? '') === 'on',
    'modes' => xdebug_info('mode'),
    'jit' => ini_get('opcache.jit'),
    'checksFiles' => (bool) ini_get('opcache.validate_timestamps'),
]);
