const express = require('express');
const bcrypt = require('bcrypt');
const session = require('express-session');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const app = express();
if (process.env.RENDER === 'true') {
    app.set('trust proxy', 1);
    process.env.TZ = 'Asia/Seoul';
}
const db = new DatabaseSync(process.env.NODE_ENV === 'test' ? ':memory:' : 'board.db');

db.exec(`
    CREATE TABLE IF NOT EXISTS user (
        userid TEXT PRIMARY KEY NOT NULL,
        passwd TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        reg_date TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS board (
        idx INTEGER PRIMARY KEY AUTOINCREMENT,
        userid TEXT NOT NULL REFERENCES user(userid),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        hit INTEGER NOT NULL DEFAULT 0,
        reg_date TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        reg_ip TEXT
    );
`);

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));
app.use(session({
    secret: randomBytes(32).toString('hex'),
    cookie: { sameSite: 'lax', secure: 'auto' },
    resave: false,
    saveUninitialized: false
}));

app.get('/', (req, res) => {
    res.redirect(req.session.userid ? '/board' : '/login');
});

app.get('/register', (req, res) => {
    res.render('register', { error: '' });
});

app.post('/register', async (req, res) => {
    const { userid, passwd, name, email } = req.body || {};
    function rejectForm(error) {
        return res.status(400).render('register', { error });
    }
    if (![userid, passwd, name, email].every(value => typeof value === 'string' && value.trim())) {
        return rejectForm('모든 항목을 입력해 주세요.');
    }
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
        return rejectForm('이메일 주소를 확인해 주세요.');
    }
    if (Buffer.byteLength(passwd) > 72) {
        return rejectForm('비밀번호는 72바이트 이내로 입력해 주세요.');
    }

    const hash = await bcrypt.hash(passwd, 10);
    const result = db.prepare(`
        INSERT INTO user (userid, passwd, name, email) VALUES (?, ?, ?, ?)
        ON CONFLICT(userid) DO NOTHING
    `).run(userid.trim(), hash, name.trim(), email.trim());
    if (!result.changes) return rejectForm('이미 사용 중인 아이디입니다.');
    res.redirect('/login');
});

app.get('/login', (req, res) => {
    if (req.session.userid) return res.redirect('/board');
    res.render('login', { error: '' });
});

app.post('/login', async (req, res, next) => {
    const { userid, passwd } = req.body || {};
    const user = typeof userid === 'string' &&
        db.prepare('SELECT userid, passwd FROM user WHERE userid = ?').get(userid.trim());
    if (!user || typeof passwd !== 'string' || Buffer.byteLength(passwd) > 72 ||
        !await bcrypt.compare(passwd, user.passwd)) {
        return res.status(401).render('login', { error: '아이디 또는 비밀번호를 확인해 주세요.' });
    }
    req.session.regenerate(err => {
        if (err) return next(err);
        req.session.userid = user.userid;
        res.redirect('/board');
    });
});

app.post('/logout', (req, res, next) => {
    req.session.destroy(err => {
        if (err) return next(err);
        res.redirect('/login');
    });
});

app.use('/board', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.session.userid) return res.redirect('/login');
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Number(req.query.page);
    res.locals.userid = req.session.userid;
    res.locals.q = q;
    res.locals.page = Number.isSafeInteger(page) && page > 0 ? page : 1;
    res.locals.listUrl = n => '/board?page=' + n + '&q=' + encodeURIComponent(q);
    res.locals.query = res.locals.listUrl(res.locals.page).slice('/board'.length);
    next();
});

app.get('/board', (req, res) => {
    const { q, page, listUrl } = res.locals;
    const size = 10;
    const filter = 'WHERE instr(lower(title), lower(?)) OR instr(lower(content), lower(?))';
    const total = db.prepare('SELECT count(*) AS total FROM board ' + filter).get(q, q).total;
    const pages = Math.max(1, Math.ceil(total / size));
    if (page > pages) return res.redirect(listUrl(pages));
    const posts = db.prepare(`
        SELECT idx, title, userid, hit, reg_date FROM board ${filter}
        ORDER BY idx DESC LIMIT ? OFFSET ?
    `).all(q, q, size, (page - 1) * size);
    res.render('list', { posts, total, pages });
});

app.get('/board/write', (req, res) => {
    res.render('form', { post: { title: '', content: '' }, error: '' });
});

// 작성과 수정에서 같은 입력 검사를 사용한다.
function savePost(req, res) {
    const { title, content } = req.body || {};
    const post = {
        idx: req.post?.idx,
        title: typeof title === 'string' ? title.trim() : '',
        content: typeof content === 'string' ? content.trim() : ''
    };
    if (!post.title || !post.content || post.title.length > 100) {
        return res.status(400).render('form', { post, error: '제목(100자 이내)과 본문을 모두 입력해 주세요.' });
    }
    if (req.post) {
        db.prepare('UPDATE board SET title = ?, content = ? WHERE idx = ? AND userid = ?')
            .run(post.title, post.content, post.idx, req.session.userid);
        return res.redirect('/board' + res.locals.query);
    }
    db.prepare('INSERT INTO board (userid, title, content, reg_ip) VALUES (?, ?, ?, ?)')
        .run(req.session.userid, post.title, post.content, req.ip);
    res.redirect('/board');
}
app.post('/board/write', savePost);

app.param('idx', (req, res, next, idx) => {
    if (/^[1-9]\d*$/.test(idx)) {
        req.post = db.prepare('SELECT * FROM board WHERE idx = ?').get(idx);
    }
    if (!req.post) return res.status(404).send('게시글을 찾을 수 없습니다.');
    next();
});

app.get('/board/:idx', (req, res) => {
    const post = req.post;
    if (post.userid !== req.session.userid) {
        db.prepare('UPDATE board SET hit = hit + 1 WHERE idx = ?').run(post.idx);
        post.hit++;
    }
    res.render('view', { post });
});

function authorOnly(req, res, next) {
    if (req.post.userid !== req.session.userid) {
        return res.status(403).send('작성자만 수정하거나 삭제할 수 있습니다.');
    }
    next();
}

app.get('/board/:idx/edit', authorOnly, (req, res) => {
    res.render('form', { post: req.post, error: '' });
});
app.post('/board/:idx/edit', authorOnly, savePost);
app.post('/board/:idx/delete', authorOnly, (req, res) => {
    db.prepare('DELETE FROM board WHERE idx = ? AND userid = ?').run(req.post.idx, req.session.userid);
    res.redirect('/board' + res.locals.query);
});

if (require.main === module) {
    const port = Number(process.env.PORT || 3000);
    app.listen(port, '0.0.0.0', () => console.log('서버 실행 포트:', port));
}
module.exports = app;
