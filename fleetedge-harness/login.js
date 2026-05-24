/**
 * FleetEdge Headless Login + JWT Capture
 * ──────────────────────────────────────
 * Launches Puppeteer, navigates to FleetEdge, logs in, and captures
 * the Bearer JWT via network interception (same method the extension uses).
 */

const puppeteer = require('puppeteer');
const fs = require('fs').promises;
const path = require('path');

const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
const COOKIES_PATH = path.join(ARTIFACTS_DIR, 'cookies.json');
const TOKEN_PATH = path.join(ARTIFACTS_DIR, 'token.json');

const LOGIN_URL = process.env.FLEETEDGE_LOGIN_URL || 'https://fleetedge.home.tatamotors';
const USERNAME = process.env.FLEETEDGE_USERNAME;
const PASSWORD = process.env.FLEETEDGE_PASSWORD;

async function ensureDir(dir) {
  try { await fs.mkdir(dir, { recursive: true }); } catch (_) {}
}

async function loadCookies(page) {
  try {
    const data = await fs.readFile(COOKIES_PATH, 'utf8');
    const cookies = JSON.parse(data);
    await page.setCookie(...cookies);
    console.log('[login] Loaded persisted cookies');
    return true;
  } catch {
    return false;
  }
}

async function saveCookies(page) {
  const cookies = await page.cookies();
  await fs.writeFile(COOKIES_PATH, JSON.stringify(cookies, null, 2));
}

async function captureTokenViaNetworkInterception(page) {
  return new Promise((resolve) => {
    let captured = null;
    const timeout = setTimeout(() => resolve(captured), 15000);

    page.on('request', (req) => {
      const headers = req.headers();
      const auth = headers['authorization'];
      if (auth && auth.startsWith('Bearer ')) {
        const token = auth.substring(7);
        if (token.length > 50 && !captured) {
          captured = token;
          clearTimeout(timeout);
          resolve(captured);
        }
      }
    });

    page.on('response', async (res) => {
      try {
        const headers = res.headers();
        const auth = headers['authorization'];
        if (auth && auth.startsWith('Bearer ') && !captured) {
          captured = auth.substring(7);
          clearTimeout(timeout);
          resolve(captured);
        }
      } catch (_) {}
    });
  });
}

async function captureTokenViaLocalStorage(page) {
  return page.evaluate(() => {
    function isJwt(str) {
      if (typeof str !== 'string') return false;
      const parts = str.split('.');
      return parts.length === 3 && parts[1].length > 20;
    }
    function decodeJwt(token) {
      try {
        const parts = token.split('.');
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(base64));
      } catch { return null; }
    }
    function scan(storage) {
      const jwts = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        const val = storage.getItem(key);
        if (!val) continue;
        if (isJwt(val)) jwts.push({ token: val, key, source: storage === localStorage ? 'localStorage' : 'sessionStorage' });
        try {
          const obj = JSON.parse(val);
          const tok = obj.access_token || obj.token || obj.accessToken || obj.id_token;
          if (tok && isJwt(tok)) jwts.push({ token: tok, key, source: storage === localStorage ? 'localStorage' : 'sessionStorage' });
        } catch (_) {}
      }
      return jwts;
    }
    const all = [...scan(localStorage), ...scan(sessionStorage)];
    for (const j of all) {
      const payload = decodeJwt(j.token);
      if (payload && payload.fleet_id) return { ...j, payload };
    }
    return all[0] || null;
  });
}

async function run() {
  if (!USERNAME || !PASSWORD) {
    console.error('[login] FLEETEDGE_USERNAME and FLEETEDGE_PASSWORD must be set in .env');
    process.exit(1);
  }

  await ensureDir(ARTIFACTS_DIR);

  console.log('[login] Launching browser...');
  const browser = await puppeteer.launch({
    headless: 'chrome',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--window-size=1280,900',
    ],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  const hadCookies = await loadCookies(page);
  const tokenPromise = captureTokenViaNetworkInterception(page);

  console.log(`[login] Navigating to ${LOGIN_URL}`);
  await page.goto(LOGIN_URL, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'login-page.png') });

  const currentUrl = page.url();
  if (!currentUrl.includes('/login') && !currentUrl.includes('/signin')) {
    console.log('[login] Already on dashboard (cookies valid)');
    await new Promise(r => setTimeout(r, 3000));
  } else {
    console.log('[login] On login page, filling credentials...');

    const usernameSelectors = ['input[type="text"]', 'input[name="username"]', 'input[name="userName"]', '#username', '#userName', 'input[placeholder*="user" i]'];
    let usernameInput = null;
    for (const sel of usernameSelectors) {
      usernameInput = await page.$(sel);
      if (usernameInput) break;
    }
    if (!usernameInput) {
      console.error('[login] Could not find username input. Screenshot saved to login-page.png');
      await browser.close();
      process.exit(1);
    }
    // Use direct value injection to bypass any JS typing interference
    await page.evaluate((u, p) => {
      const userEl = document.querySelector('input[type="text"]') || document.querySelector('input[name="username"]') || document.querySelector('#username');
      const passEl = document.querySelector('input[type="password"]') || document.querySelector('input[name="password"]') || document.querySelector('#password');
      if (userEl) { userEl.value = u; userEl.dispatchEvent(new Event('input', { bubbles: true })); userEl.dispatchEvent(new Event('change', { bubbles: true })); }
      if (passEl) { passEl.value = p; passEl.dispatchEvent(new Event('input', { bubbles: true })); passEl.dispatchEvent(new Event('change', { bubbles: true })); }
    }, USERNAME, PASSWORD);

    console.log('[login] Credentials injected into form fields');

    const captchaSelectors = ['input[name="captcha"]', '#captcha', 'input[placeholder*="captcha" i]', 'input[name*="captcha" i]'];
    let captchaInput = null;
    for (const sel of captchaSelectors) {
      captchaInput = await page.$(sel);
      if (captchaInput) break;
    }

    if (captchaInput) {
      let captchaCode = process.env.CAPTCHA || process.env.captcha;

      if (!captchaCode) {
        // Auto-read captcha via OCR from the base64 image
        console.log('[login] Captcha detected — running OCR...');
        const captchaBase64 = await page.evaluate(() => {
          const img = document.querySelector('.captcha-image-container img');
          return img ? img.src : null;
        });

        if (captchaBase64 && captchaBase64.startsWith('data:image')) {
          const base64Data = captchaBase64.replace(/^data:image\/\w+;base64,/, '');
          const buffer = Buffer.from(base64Data, 'base64');
          const captchaPath = path.join(ARTIFACTS_DIR, 'captcha-auto.png');
          await fs.writeFile(captchaPath, buffer);

          const { createWorker } = require('tesseract.js');
          const worker = await createWorker('eng');
          const { data: { text } } = await worker.recognize(captchaPath);
          await worker.terminate();

          const digits = text.replace(/\D/g, '');
          if (digits.length === 4) {
            captchaCode = digits;
            console.log(`[login] OCR result: ${captchaCode}`);
          } else {
            console.warn(`[login] OCR could not read 4 digits (got: "${text.trim()}"). Using env CAPTCHA=XXXX if available.`);
          }
        }
      }

      if (!captchaCode) {
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'captcha.png') });
        console.error('[login] CAPTCHA required! Screenshot saved to artifacts/captcha.png');
        console.error('[login] Run again with: CAPTCHA=XXXX node login.js');
        await browser.close();
        process.exit(2);
      }

      console.log(`[login] Filling captcha: ${captchaCode}`);
      await captchaInput.type(captchaCode, { delay: 10 });
    }

    const submitSelectors = ['button[type="submit"]', 'input[type="submit"]', '.login-btn', '.btn-login'];
    let submitBtn = null;
    for (const sel of submitSelectors) {
      try {
        submitBtn = await page.$(sel);
        if (submitBtn) break;
      } catch (_) {}
    }
    if (!submitBtn) {
      await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button, input[type="submit"]'));
        const loginBtn = btns.find(b => /login|sign.in|submit/i.test(b.innerText || b.value));
        if (loginBtn) loginBtn.click();
      });
    } else {
      await submitBtn.click();
    }

    console.log('[login] Submitted login, waiting for navigation...');
    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {
      console.log('[login] Navigation timeout, checking current state...');
    });

    await new Promise(r => setTimeout(r, 3000));
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'post-login.png') });
  }

  let token = await tokenPromise;
  let tokenSource = 'network_intercept';

  if (!token) {
    console.log('[login] Network interception did not catch token, trying localStorage...');
    const lsResult = await captureTokenViaLocalStorage(page);
    if (lsResult) {
      token = lsResult.token;
      tokenSource = lsResult.source;
      console.log(`[login] Found token in ${lsResult.key} (${tokenSource})`);
    }
  } else {
    console.log('[login] Token captured via network interception');
  }

  if (!token) {
    console.error('[login] Could not capture FleetEdge JWT. Screenshot saved to post-login.png');
    await browser.close();
    process.exit(1);
  }

  let payload = null;
  try {
    const parts = token.split('.');
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    payload = JSON.parse(Buffer.from(base64, 'base64').toString());
  } catch (_) {}

  const tokenDoc = {
    token,
    capturedAt: new Date().toISOString(),
    source: tokenSource,
    fleetId: payload?.fleet_id || payload?.fleetId || null,
    exp: payload?.exp || null,
  };

  await fs.writeFile(TOKEN_PATH, JSON.stringify(tokenDoc, null, 2));
  console.log(`[login] Token saved to ${TOKEN_PATH}`);
  console.log(`[login] Fleet ID: ${tokenDoc.fleetId || 'unknown'}`);
  console.log(`[login] Expires: ${tokenDoc.exp ? new Date(tokenDoc.exp * 1000).toISOString() : 'unknown'}`);

  await saveCookies(page);
  await browser.close();
  console.log('[login] Done.');
}

run().catch(err => {
  console.error('[login] Fatal error:', err.message);
  process.exit(1);
});
