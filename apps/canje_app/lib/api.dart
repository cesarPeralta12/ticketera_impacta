/// Cliente de la API de puerta (`/api/v1`) del panel de iPass.
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'bar.dart';
import 'models.dart';

/// Error de la API con un mensaje que se puede mostrar al portero.
class ApiException implements Exception {
  const ApiException(this.message, {this.status, this.offline = false, this.code, this.detail});

  final String message;
  final int? status;

  /// Código de la API, por ejemplo PASSWORD_CHANGE_REQUIRED.
  final String? code;

  /// Dato extra que acompaña a algunos errores (por ejemplo, el código de la otra entrada que ya tiene la tarjeta).
  final String? detail;

  bool get passwordChangeRequired => code == 'PASSWORD_CHANGE_REQUIRED';

  /// No se pudo llegar al servidor (sin internet, servidor caído).
  final bool offline;

  /// La sesión del teléfono ya no es válida: hay que volver a iniciar sesión.
  bool get unauthorized => status == 401;

  @override
  String toString() => message;
}

/// Versión de la app: viaja en cada petición para que el panel muestre qué versión tiene cada teléfono.
const appVersion = String.fromEnvironment('APP_VERSION', defaultValue: '0.2.0');

/// Par de tokens: el de acceso es corto; el de renovación lo cambia por uno nuevo (y él mismo se renueva).
class TokenPair {
  const TokenPair({required this.token, required this.refreshToken});

  final String token;
  final String refreshToken;
}

class LoginResult {
  const LoginResult({
    required this.token,
    required this.refreshToken,
    required this.name,
    required this.role,
    this.mustChangePassword = false,
  });

  final String token;
  final String refreshToken;
  final String name;
  final String role;

  /// Cuenta con contraseña temporal: debe cambiarla antes de usar la app.
  final bool mustChangePassword;
}

/// Resultado oficial de una lectura subida al servidor.
class ServerScanResult {
  const ServerScanResult({required this.id, required this.result, this.ticket});

  final String id;
  final String result;
  final TicketRow? ticket;
}

/// Lo que respondió el servidor a una lectura de QR de consumo.
class BarReadResult {
  const BarReadResult({required this.id, required this.result, this.voucher, this.reason});

  final String id;

  /// REDEEMED, ALREADY_REDEEMED, CANCELLED o REJECTED.
  final String result;
  final Voucher? voucher;
  final String? reason;
}

/// Decodifica la lista de entradas fuera del hilo de la interfaz (pueden ser decenas de miles).
DownloadResult _parseDownload(String body) => DownloadResult.fromJson(jsonDecode(body) as Map<String, dynamic>);

class ApiClient {
  ApiClient({required this.baseUrl, this.token, http.Client? client}) : _http = client ?? http.Client();

  final String baseUrl;
  final String? token;
  final http.Client _http;

  Uri _uri(String path, [Map<String, String>? query]) {
    final base = baseUrl.endsWith('/') ? baseUrl.substring(0, baseUrl.length - 1) : baseUrl;
    return Uri.parse('$base/api/v1$path').replace(queryParameters: query);
  }

  Map<String, String> get _headers => {
        'content-type': 'application/json',
        'user-agent': 'impacta-canje/$appVersion (${defaultTargetPlatform.name.toLowerCase()})',
        'x-app-version': appVersion,
        'x-app-platform': defaultTargetPlatform.name.toLowerCase(),
        if (token != null) 'authorization': 'Bearer $token',
      };

  Future<http.Response> _send(Future<http.Response> Function() request, {Duration timeout = const Duration(seconds: 20)}) async {
    try {
      final response = await request().timeout(timeout);
      if (response.statusCode >= 400) {
        String message = 'Error del servidor (${response.statusCode}).';
        String? code;
        String? detail;
        try {
          final body = jsonDecode(utf8.decode(response.bodyBytes));
          if (body is Map && body['error'] is String) message = body['error'] as String;
          if (body is Map && body['code'] is String) code = body['code'] as String;
          if (body is Map && body['detail'] is String) detail = body['detail'] as String;
        } catch (_) {}
        throw ApiException(message, status: response.statusCode, code: code, detail: detail);
      }
      return response;
    } on TimeoutException {
      throw const ApiException('El servidor no responde.', offline: true);
    } on http.ClientException {
      throw const ApiException('Sin conexión con el servidor.', offline: true);
    }
  }

  Future<LoginResult> login({
    required String email,
    required String password,
    required String deviceId,
    required String deviceName,
  }) async {
    final response = await _send(
      () => _http.post(
        _uri('/auth/login'),
        headers: _headers,
        body: jsonEncode({'email': email, 'password': password, 'deviceId': deviceId, 'deviceName': deviceName}),
      ),
    );
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    final staff = body['staff'] as Map<String, dynamic>;
    return LoginResult(
      token: body['token'] as String,
      refreshToken: body['refreshToken'] as String,
      name: staff['name'] as String,
      role: staff['role'] as String,
      mustChangePassword: staff['mustChangePassword'] as bool? ?? false,
    );
  }

  /// Cambia el token de renovación por un par nuevo. 401 = sesión vencida o revocada (hay que iniciar sesión).
  Future<TokenPair> refresh(String refreshToken) async {
    final response = await _send(
      () => _http.post(_uri('/auth/refresh'), headers: _headers, body: jsonEncode({'refreshToken': refreshToken})),
      timeout: const Duration(seconds: 15),
    );
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return TokenPair(token: body['token'] as String, refreshToken: body['refreshToken'] as String);
  }

  /// Vincula una tarjeta o manilla NFC a una entrada: el servidor guarda su número de serie y la huella que se leyó.
  /// No se escribe nada en la tarjeta. Errores con código: ALREADY_LINKED (la entrada ya tiene tarjeta), UID_IN_USE (la
  /// tarjeta es de otra entrada), NFC_NOT_ENABLED, TICKET_INACTIVE, INVALID_UID, FORBIDDEN.
  Future<void> linkNfcCard({required String sessionId, required String code, required String uid, required Map<String, dynamic> card, bool replace = false}) async {
    await _send(
      () => _http.post(
        _uri('/nfc-cards'),
        headers: _headers,
        body: jsonEncode({'sessionId': sessionId, 'code': code, 'uid': uid, 'card': card, if (replace) 'replace': true}),
      ),
      timeout: const Duration(seconds: 15),
    );
  }

  /// Qué entrada es la que se leyó y qué se le puede vincular (lo decide el servidor; no cambia nada). Errores con código:
  /// NOT_FOUND, IS_WRISTBAND (se leyó una manilla), WRONG_SESSION, CANCELLED, USED, NFC_NOT_ENABLED, QR_NOT_VALID, FORBIDDEN.
  Future<RedeemTicket> findForRedeem({required String sessionId, required String read}) async {
    final response = await _send(
      () => _http.post(_uri('/redeem'), headers: _headers, body: jsonEncode({'sessionId': sessionId, 'read': read})),
      timeout: const Duration(seconds: 15),
    );
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return RedeemTicket.fromJson(body['ticket'] as Map<String, dynamic>);
  }

  /// Vincula el QR de una manilla a una entrada y devuelve el código que quedó. Repetirlo con la misma manilla no hace nada.
  /// Errores con código: ALREADY_LINKED (la entrada ya tiene manilla), IN_USE (la manilla es de otra entrada), IS_TICKET (se
  /// leyó una entrada), INVALID_CODE, TICKET_INACTIVE, NOT_ENABLED, FORBIDDEN.
  Future<String> linkWristband({required String sessionId, required String code, required String wristband, bool replace = false}) async {
    final response = await _send(
      () => _http.post(
        _uri('/wristbands'),
        headers: _headers,
        body: jsonEncode({'sessionId': sessionId, 'code': code, 'wristband': wristband, if (replace) 'replace': true}),
      ),
      timeout: const Duration(seconds: 15),
    );
    return (jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>)['wristband'] as String;
  }

  Future<void> changePassword({required String current, required String next}) async {
    await _send(() => _http.post(_uri('/auth/password'), headers: _headers, body: jsonEncode({'current': current, 'next': next})));
  }

  Future<void> logout() async {
    try {
      await _send(() => _http.post(_uri('/auth/logout'), headers: _headers), timeout: const Duration(seconds: 5));
    } on ApiException {
      // Si no hay red, igual se cierra la sesión en el teléfono.
    }
  }

  /// Noches con consumo que esta cuenta puede atender en la barra.
  Future<List<BarNight>> barNights() async {
    final response = await _send(() => _http.get(_uri('/bar/nights'), headers: _headers));
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return [for (final n in body['nights'] as List) BarNight.fromJson(n as Map<String, dynamic>)];
  }

  /// Todos los QR de consumo de una noche (con su estado), para leerlos sin internet.
  Future<List<Voucher>> barDownload(String sessionId) async {
    final response = await _send(() => _http.get(_uri('/bar/nights/$sessionId'), headers: _headers), timeout: const Duration(minutes: 2));
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return [for (final v in body['vouchers'] as List) Voucher.fromJson(v as Map<String, dynamic>)];
  }

  /// Sube lecturas de QR de consumo. Cada una vuelve con su resultado (la marcó este teléfono, ya estaba leída…).
  Future<List<BarReadResult>> postBarReads(String sessionId, List<Map<String, dynamic>> reads) async {
    final response = await _send(() => _http.post(_uri('/bar/nights/$sessionId/reads'), headers: _headers, body: jsonEncode({'reads': reads})));
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return [
      for (final r in body['results'] as List)
        BarReadResult(
          id: (r as Map<String, dynamic>)['id'] as String,
          result: r['result'] as String,
          voucher: r['voucher'] == null ? null : Voucher.fromJson(r['voucher'] as Map<String, dynamic>),
          reason: r['reason'] as String?,
        ),
    ];
  }

  Future<List<Assignment>> assignments() async {
    final response = await _send(() => _http.get(_uri('/assignments'), headers: _headers));
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return [for (final s in body['sessions'] as List) Assignment.fromJson(s as Map<String, dynamic>)];
  }

  /// Lista de entradas de la función para validar sin internet. Con `since`, solo los cambios.
  Future<DownloadResult> download(String sessionId, {String? gateId, String? since}) async {
    final response = await _send(
      () => _http.get(
        _uri('/sessions/$sessionId/download', {
          'gate': ?gateId,
          'since': ?since,
        }),
        headers: _headers,
      ),
      timeout: const Duration(minutes: 2),
    );
    return compute(_parseDownload, utf8.decode(response.bodyBytes));
  }

  /// Sube lecturas. `offline: true` = ya las decidió el teléfono; `false` = el servidor decide en el momento.
  Future<List<ServerScanResult>> postScans(String sessionId, List<Map<String, dynamic>> scans) async {
    final response = await _send(
      () => _http.post(_uri('/scans'), headers: _headers, body: jsonEncode({'sessionId': sessionId, 'scans': scans})),
    );
    final body = jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
    return [
      for (final r in body['results'] as List)
        ServerScanResult(
          id: (r as Map<String, dynamic>)['id'] as String,
          result: r['result'] as String,
          ticket: r['ticket'] == null
              ? null
              : TicketRow(
                  code: (r['ticket'] as Map<String, dynamic>)['code'] as String,
                  status: TicketStatus.used,
                  sectionId: null,
                  mine: true,
                  holder: r['ticket']['holderName'] as String?,
                  type: r['ticket']['ticketType'] as String?,
                  seat: r['ticket']['seat'] as String?,
                ),
        ),
    ];
  }
}
