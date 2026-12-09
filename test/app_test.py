# End-to-End-Test der App-Variante (ttr.js) gegen eine nachgebaute myTischtennis-Seite.
import json, re, os, sys
from playwright.sync_api import sync_playwright
U = '/mnt/user-data/uploads/'
def ctxline(f): return [l for l in open(U+f, encoding='utf8').read().split('\n') if l.startswith('window.__remixContext = ')][0]
plan = ctxline('f9e287ac-attachment.txt'); hamb = ctxline('bcb142fc-attachment.txt'); own = ctxline('b9903a0a-attachment.txt'); rep = ctxline('d1c24724-attachment.txt')
meLd = json.load(open(U+'16a0652f-attachment.txt'))
for k in list(meLd.keys()):
    if k.startswith('__'): del meLd[k]
meLd[list(meLd)[0]]['currentUserProfile'] = None
meLine = 'window.__remixContext = ' + json.dumps({'state': {'loaderData': {'root': {}, **meLd}}}) + ';'
hl = json.loads(hamb[len('window.__remixContext = '):-1])['state']['loaderData']
k = [x for x in hl if 'spielerbilanzen' in x][0]
names = [p['player_firstname']+' '+p['player_lastname'] for p in hl[k]['data']['balancesheet'][0]['single_player_statistics']]
anchors = ''.join(f'<a href="/click-tt/spieler/PX{i}/spielerportrait">{n}</a>' for i, n in enumerate(names))
LOGGED = {'clicktt_team_1_id': 3112205, 'clicktt_group_1_id': 523501, 'clicktt_id': 692807, 'external_id': 'u1', 'firstname': 'Alexander', 'lastname': 'Gamer',
          'club': {'name': 'TSV Untergrombach'}, 'organization': {'short': 'BaTTV'}, 'favourite_leagues': [{'season': '26/27', 'group_id': 523501}]}
state = {'logged': len(sys.argv) > 1 and sys.argv[1] == 'logged'}
def root():
    return 'window.__remixContext = ' + json.dumps({'state': {'loaderData': {'root': {'userProfile': LOGGED if state['logged'] else None}}}}) + ';'
MYSP = 'window.__remixContext = ' + json.dumps({'state': {'loaderData': {'root': {}, 'routes/myspieltag': {'sections': [{'id': 'club', 'groups': [
    {'id': 'club-3112205', 'name': 'Erwachsene', 'category': 'Erwachsene', 'links': []},
    {'id': 'club-3228480', 'name': 'Erwachsene', 'category': 'Erwachsene', 'competition': 'Pokal', 'links': [{'href': '/click-tt/BaTTV/P_26--27/pokalspiele/-/gruppe/534918/spielplan/gesamt'}]},
    {'id': 'club-3142174', 'name': 'Jugend 19', 'category': 'Jugend', 'competition': 'Pokal', 'links': [{'href': '/click-tt/BaTTV/P_26--27/pokalspiele/-/gruppe/999/spielplan/gesamt'}]}]}]}}}}) + ';'
CUP = 'window.__remixContext = ' + json.dumps({'state': {'loaderData': {'root': {}, 'routes/x/pokal': {'data': {'rounds': [
    {'meeting_id': 777, 'date': '2026-10-09T18:30:00.000+00:00', 'team_home': 'TSV Untergrombach', 'team_home_id': 3228480, 'team_away': 'TTC Odenheim', 'team_away_id': 5, 'matches_won': 4, 'matches_lost': 2, 'is_meeting_complete': True, 'round_name': '1. Runde'},
    {'meeting_id': 778, 'date': '2026-12-18T19:30:00.000+00:00', 'team_home': 'TV Forst', 'team_home_id': 9, 'team_away': 'TSV Untergrombach', 'team_away_id': 3228480, 'is_meeting_complete': False, 'round_name': 'Viertelfinale'},
    {'meeting_id': 779, 'date': '2026-12-18T19:30:00.000+00:00', 'team_home': 'A', 'team_home_id': 1, 'team_away': 'B', 'team_away_id': 2, 'is_meeting_complete': False}]}}}}}) + ';'
def page(line, extra=''): return f'<html><head><meta name="viewport" content="width=device-width"></head><body style="background:#fff">{extra}<h1>myTischtennis (Nachbau)</h1><form><input placeholder="E-Mail"><input placeholder="Passwort" type="password"><button>Einloggen</button></form><script>{line}</script></body></html>'
def handler(route):
    p = route.request.url.split('mytischtennis.de', 1)[1]
    if p in ('/', '/click-tt', '/login'): h = page(root())
    elif p.startswith('/myspieltag'): h = page(MYSP)
    elif 'pokalspiele' in p: h = page(CUP)
    elif '/spielbericht/' in p: h = page(rep)
    elif 'spielplan/gesamt' in p: h = page(plan)
    elif 'PX' in p:
        i = int(re.search(r'PX(\d+)', p).group(1))
        h = page('window.__remixContext = ' + json.dumps({'state': {'loaderData': {'routes/click-tt+/spieler.$id.spielerportrait.($match_type)': {'data': {'player_infos': {'ttr': 1100+i*30, 'qttr': 1100}}}}}}) + ';')
    elif 'P54923820' in p: h = page(meLine)
    elif '3112205' in p: h = page(own, '<a href="/click-tt/spieler/P54923820/spielerportrait">Gamer, Alexander</a>')
    elif 'spielerbilanzen' in p: h = page(hamb, anchors)
    else: return route.fulfill(status=404, body='nf')
    route.fulfill(status=200, content_type='text/html', body=h)
code = open('../android/app/src/main/assets/ttr.js').read()
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('https://www.mytischtennis.de/**', handler)
    pg.goto('https://www.mytischtennis.de/click-tt')
    pg.evaluate("c => { window.__TTR_APP__ = true; (0, eval)(c); }", code)
    if not state['logged']:
        pg.wait_for_timeout(800); pg.screenshot(path='app_welcome.png')
        pg.click('#ttr-connect'); pg.wait_for_timeout(800)
        pg.evaluate("c => { window.__TTR_APP__ = true; (0, eval)(c); }", code)
        pg.wait_for_timeout(500); pg.screenshot(path='app_login.png')
        print('url after connect', pg.url, 'banner', pg.locator('#ttr-login-banner').count(), 'errors', errs)
    else:
        pg.wait_for_timeout(300); pg.screenshot(path='app_loading.png')
        pg.wait_for_selector('#ttr-app-overlay iframe', timeout=90000); pg.wait_for_timeout(1500)
        fr = pg.frame_locator('#ttr-app-overlay iframe')
        print('agenda rows', fr.locator('.ag-row').count(), 'cup chips', fr.locator('.chip-cup').count(), 'errors', errs)
        pg.screenshot(path='app_main.png')
        fr.locator('#tabbar button[data-go="liga"]').click(); pg.wait_for_timeout(600)
        fr.locator('text=Pokal & weitere Wettbewerbe').scroll_into_view_if_needed(); pg.wait_for_timeout(300)
        pg.screenshot(path='app_cup.png')
        pg.click('text=myTT'); pg.wait_for_timeout(300)
        print('fab', pg.locator('#ttr-fab').count())
    b.close()
