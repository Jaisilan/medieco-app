import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = Path(__file__).resolve().parents[1] / 'website'
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=base))
Thread(target=server.serve_forever, daemon=True).start()
site = f'http://127.0.0.1:{server.server_port}'
order_id = 'aaaaaaaa-0000-4000-8000-000000000000'
receipt = dict(reference='BC-100123', paidAt='2026-12-14T03:00:00Z', amountSen=48000)
order = dict(id=order_id, name='Fixture plan', orderNumber=receipt['reference'],
             paidAt=receipt['paidAt'], delivery={}, orders=[], receipt=receipt)
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), headless=True, args=['--no-sandbox'])
    page = browser.new_page(viewport={'width':390, 'height':844})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    state = {'authenticated':False, 'request':None}
    def handle(route):
        r = route.request
        name = urlsplit(r.url).path.rstrip('/').split('/')[-1]
        if name == 'tracking-order':
            route.fulfill(json=order if state['authenticated'] else {'error':'tracking_session_required'},
                          status=200 if state['authenticated'] else 401)
        elif name == 'tracking-config': route.fulfill(json={'available': True})
        elif name == 'tracking-request':
            state['request'] = r.post_data_json
            route.fulfill(json={'accepted':True}, status=202)
        elif name == 'tracking-claim':
            assert r.post_data_json.get('token') == 'a'*64
            state['authenticated'] = True
            route.fulfill(json={'authorized':True})
        elif name == 'tracking-logout':
            state['authenticated'] = False
            route.fulfill(json={'ok':True})
        else: raise AssertionError(name)
    page.route('**/bloomcare/api/**', handle)
    page.goto(f'{site}/bloomcare/order-status/?order={order_id}&ref=BC-100123')
    expect(page.locator('#tracking-reference-input')).to_have_value('BC-100123')
    expect(page.locator('#tracking-receipt-action')).to_be_hidden()
    page.locator('#tracking-email-input').evaluate("element => { element.value = 'paid@example.test'; element.dispatchEvent(new Event('input', { bubbles: true })); }")
    page.locator('#tracking-request-form button').evaluate("element => element.click()")
    expect(page.locator('#checkout-alert')).to_contain_text('Jika butiran sepadan')
    assert state['request'] == {'email':'paid@example.test','reference':'BC-100123'}
    page.goto(f'{site}/bloomcare/order-status/#token='+'a'*64)
    page.locator('#tracking-claim-button').evaluate("element => element.click()")
    assert page.locator('#tracking-receipt-action').evaluate('el => !el.hidden && getComputedStyle(el).display !== "none"')
    page.locator('#tracking-receipt-toggle').evaluate("element => element.click()")
    expect(page.locator('#tracking-receipt-reference')).to_have_text('BC-100123')
    expect(page.locator('#tracking-receipt-total')).to_contain_text('480.00')
    assert page.locator('#tracking-receipt-body').evaluate('el => !el.hidden && getComputedStyle(el).display !== "none"')
    page.locator('#tracking-sign-out').evaluate("element => element.click()")
    expect(page.locator('#tracking-email-input')).to_be_visible()
    expect(page.locator('#tracking-receipt-action')).to_be_hidden()
    assert not errors, errors
    browser.close()
server.shutdown()
print('Mobile viewport passed: number, one-time tracking link, receipt, logout')
