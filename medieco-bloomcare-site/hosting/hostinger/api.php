<?php
declare(strict_types=1);

const SITE_ORIGIN = 'https://medieco.my';
const COMMERCE_ENDPOINT = 'https://glbgrkalikmhnzmejvhi.supabase.co/functions/v1/bloomcare-commerce/';
const MAX_REQUEST_BYTES = 16384;

function failRequest(int $status, string $error): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $error]);
    exit;
}

header('Cache-Control: private, no-store');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');

$path = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
if (!is_string($path) || !preg_match('~^/bloomcare/api/([a-z-]+)/?$~D', $path, $matches)) {
    failRequest(404, 'route_not_found');
}

$action = $matches[1];
$routes = [
    'checkout-mode' => 'GET',
    'login' => 'GET',
    'callback' => 'GET',
    'session' => 'GET',
    'member-code' => 'POST',
    'member-verify' => 'POST',
    'orders' => 'GET',
    'methods' => 'GET',
    'status' => 'GET',
    'logout' => 'POST',
    'cart' => 'POST',
    'change-method' => 'POST',
    'pay' => 'POST',
    'tracking-config' => 'GET',
    'tracking-request' => 'POST',
    'tracking-claim' => 'POST',
    'tracking-order' => 'GET',
    'tracking-logout' => 'POST',
];
if (!isset($routes[$action])) {
    failRequest(404, 'route_not_found');
}

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if ($method !== $routes[$action]) {
    header('Allow: ' . $routes[$action]);
    failRequest(405, 'method_not_allowed');
}

$headers = ['Accept: application/json', 'X-BloomCare-Site-Origin: ' . SITE_ORIGIN];
$body = null;
if ($method === 'POST') {
    if (($_SERVER['HTTP_ORIGIN'] ?? '') !== SITE_ORIGIN) {
        failRequest(403, 'origin_not_allowed');
    }
    $body = file_get_contents('php://input', false, null, 0, MAX_REQUEST_BYTES + 1);
    if ($body === false || strlen($body) > MAX_REQUEST_BYTES) {
        failRequest(413, 'request_too_large');
    }
    $headers[] = 'Origin: ' . SITE_ORIGIN;
    $headers[] = 'Content-Type: application/json';
}

$cookies = [];
foreach (explode(';', $_SERVER['HTTP_COOKIE'] ?? '') as $cookie) {
    $cookie = trim($cookie);
    if (preg_match('~^__Secure-bloomcare-(login|session|tracking|member-code)=[A-Za-z0-9+/=]{1,4096}$~D', $cookie)) {
        $cookies[] = $cookie;
    }
}
if ($cookies) {
    $headers[] = 'Cookie: ' . implode('; ', $cookies);
}

$query = $_SERVER['QUERY_STRING'] ?? '';
$upstream = COMMERCE_ENDPOINT . $action . ($query === '' ? '' : '?' . $query);
if (!function_exists('curl_init')) {
    failRequest(502, 'commerce_unavailable');
}

$request = curl_init($upstream);
$responseHeaders = [];
curl_setopt_array($request, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CUSTOMREQUEST => $method,
    CURLOPT_HTTPHEADER => $headers,
    CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT => 5,
    CURLOPT_TIMEOUT => 40,
    CURLOPT_HEADERFUNCTION => static function ($request, string $line) use (&$responseHeaders): int {
        $parts = explode(':', trim($line), 2);
        if (count($parts) === 2) {
            [$name, $value] = $parts;
            $name = strtolower($name);
            if (in_array($name, ['content-type', 'content-disposition', 'location', 'set-cookie'], true)) {
                $responseHeaders[] = [$name, ltrim($value)];
            }
        }
        return strlen($line);
    },
]);
if ($body !== null) {
    curl_setopt($request, CURLOPT_POSTFIELDS, $body);
}
$response = curl_exec($request);
$status = (int) curl_getinfo($request, CURLINFO_RESPONSE_CODE);
curl_close($request);
if ($response === false || $status < 200) {
    failRequest(502, 'commerce_unavailable');
}

http_response_code($status);
foreach ($responseHeaders as [$name, $value]) {
    header($name . ': ' . $value, $name !== 'set-cookie', $status);
}
echo $response;
