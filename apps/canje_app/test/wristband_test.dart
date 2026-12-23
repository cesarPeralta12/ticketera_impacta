import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:impacta_canje/api.dart';
import 'package:impacta_canje/models.dart';

/// Un servidor de mentira que anota lo que se le pide y responde siempre lo mismo.
({ApiClient api, List<http.Request> requests}) _server(int status, Map<String, dynamic> body) {
  final requests = <http.Request>[];
  final client = MockClient((request) async {
    requests.add(request);
    return http.Response.bytes(utf8.encode(jsonEncode(body)), status, headers: {'content-type': 'application/json'});
  });
  return (api: ApiClient(baseUrl: 'https://panel.test', token: 'token-de-prueba', client: client), requests: requests);
}

void main() {
  test('leer la entrada: manda lo leído tal cual y trae de quién es y qué se le puede vincular', () async {
    final s = _server(200, {
      'ticket': {'code': 'ABCDE12345', 'holder': 'Ana Pérez', 'document': null, 'type': 'Prensa', 'seat': null, 'currentUid': null, 'nfc': false, 'qrWristbands': true, 'currentWristband': 'MN-0001', 'notice': null},
    });
    final t = await s.api.findForRedeem(sessionId: 's1', read: 'TK1.ABCDE12345.firma');
    expect(s.requests.single.url.path, '/api/v1/redeem');
    expect(jsonDecode(s.requests.single.body), {'sessionId': 's1', 'read': 'TK1.ABCDE12345.firma'});
    expect((t.holder, t.type, t.qrWristbands, t.nfc, t.currentWristband), ('Ana Pérez', 'Prensa', true, false, 'MN-0001'));
  });

  test('vincular la manilla: solo pide reemplazar cuando la entrada ya tenía una', () async {
    final s = _server(200, {'ok': true, 'code': 'ABCDE12345', 'wristband': 'MN-0002', 'replaced': false});
    expect(await s.api.linkWristband(sessionId: 's1', code: 'ABCDE12345', wristband: 'MN-0002'), 'MN-0002');
    await s.api.linkWristband(sessionId: 's1', code: 'ABCDE12345', wristband: 'MN-0002', replace: true);
    expect(s.requests.map((r) => r.url.path).toSet(), {'/api/v1/wristbands'});
    expect([for (final r in s.requests) jsonDecode(r.body)], [
      {'sessionId': 's1', 'code': 'ABCDE12345', 'wristband': 'MN-0002'},
      {'sessionId': 's1', 'code': 'ABCDE12345', 'wristband': 'MN-0002', 'replace': true},
    ]);
  });

  test('una manilla que ya es de otra entrada llega con su motivo y el código de la otra', () async {
    final s = _server(409, {'error': 'Esta manilla ya está vinculada a otra entrada de la función.', 'code': 'IN_USE', 'detail': 'ZZZZZ99999'});
    await expectLater(
      s.api.linkWristband(sessionId: 's1', code: 'ABCDE12345', wristband: 'MN-0001'),
      throwsA(isA<ApiException>().having((e) => e.code, 'code', 'IN_USE').having((e) => e.detail, 'detail', 'ZZZZZ99999').having((e) => e.offline, 'offline', false)),
    );
  });

  test('la función dice si el evento usa manillas con QR, y se conserva al guardarla en el teléfono', () {
    Map<String, dynamic> json(Map<String, dynamic> extra) =>
        {'sessionId': 's1', 'title': 'Congreso', 'startsAt': '2026-12-23T20:00:00.000Z', 'venue': 'Teatro', 'gates': <dynamic>[], 'methods': ['QR'], ...extra};
    expect(Assignment.fromJson(json({})).wristbands, isFalse, reason: 'un servidor anterior no lo manda');
    final a = Assignment.fromJson(json({'wristbands': true}));
    expect(a.wristbands, isTrue);
    expect(Assignment.fromJson(jsonDecode(jsonEncode(a.toJson())) as Map<String, dynamic>).wristbands, isTrue);
  });

  test('una entrada de la lista del teléfono se canjea por NFC, como siempre', () {
    final t = RedeemTicket.fromRow(const TicketRow(code: 'ABCDE12345', status: TicketStatus.valid, sectionId: null, mine: true, holder: 'Ana', nfcUid: 'A1B2C3D4'));
    expect((t.nfc, t.qrWristbands, t.currentUid), (true, false, 'A1B2C3D4'));
  });
}
