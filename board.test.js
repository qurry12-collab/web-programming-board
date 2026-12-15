const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const app = require('./app');

test('회원가입, 세션, 검색, 페이지 이동, 작성자 권한과 조회수', async t => {
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await require('node:events').once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    function client() {
        let cookie = '';
        return async (path, status, data, location) => {
            const res = await fetch(base + path, {
                redirect: 'manual', headers: { cookie },
                method: data ? 'POST' : 'GET',
                body: data ? new URLSearchParams(data) : undefined
            });
            if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
            const html = await res.text();
            assert.equal(res.status, status, path + ' ' + html.slice(0, 250));
            if (location) assert.equal(res.headers.get('location'), location);
            return html;
        };
    }
    const a = client(), b = client();
    await a('/', 302, null, '/login');
    await a('/login', 200);
    await a('/register', 200);
    for (const path of ['/board','/board/write','/board/1','/board/1/edit']) {
        await a(path, 302, null, '/login');
    }
    for (const [request, userid] of [[a,'alice'],[b,'bob']]) {
        const user = { userid, passwd: 'sample', name: userid, email: userid+'@example.com' };
        await request('/register', 302, user, '/login');
        await request('/register', 400, user);
        await request('/login', 401, { ...user, passwd: 'wrong' });
        await request('/login', 302, user, '/board');
        await request('/', 302, null, '/board');
    }
    await a('/board/write', 200);
    await a('/board/write', 400, { title: ' ', content: 'test' });
    const post = { title: '수업', content: 'A&B <script>', userid: 'bob' };
    for (let i = 0; i < 11; i++) await a('/board/write', 302, post, '/board');
    const query = '?page=2&q=A%26B';
    const list = '/board'+query;
    assert.match(await a(list, 200), /\/board\/1\?page=2&amp;q=A%26B/);
    const detail = await a('/board/1'+query, 200);
    assert.match(detail, /alice · .*조회 0/);
    assert.match(detail, /&lt;script&gt;/);
    assert.match(detail, /confirm\(/);
    assert.match(detail, /\/board\?page=2&amp;q=A%26B/);
    const other = await b('/board/1', 200);
    assert.match(other, /조회 1/);
    assert.doesNotMatch(other, /\/delete|\/edit/);
    await b('/board/1/edit', 403);
    await b('/board/1/edit', 403, post);
    await b('/board/1/delete', 403, {});
    await a('/board/1/edit'+query, 200);
    await a('/board/1/edit'+query, 302, { ...post, title: '수정됨' }, list);
    assert.match(await a('/board?q=수정됨', 200), /수정됨/);
    assert.match(await a('/board/1', 200), /조회 1/);
    await a('/board/1/delete'+query, 302, {}, list);
    await a(list, 302, null, '/board?page=1&q=A%26B');
    await a('/board/1', 404);
    await a('/logout', 302, {}, '/login');
    await a('/board/write', 302, post, '/login');
});
