export function encirclePage(title: string, message: string, form = false, status = 200, cookie?: string) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Encircle</title>
<style>:root{font:16px/1.55 system-ui,sans-serif;color:#20372d;background:#f4f4ec}*{box-sizing:border-box}body{margin:0;padding:24px}main{max-width:520px;margin:9vh auto}.brand{font-size:24px;font-weight:750;letter-spacing:-.04em}h1{font-size:clamp(32px,7vw,48px);line-height:1.1;letter-spacing:-.04em;margin:36px 0 16px}p{color:#59665c}button,a.button{display:inline-block;padding:13px 20px;border:0;border-radius:8px;background:#243e33;color:#fffef9;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}button:focus-visible,input:focus-visible{outline:3px solid #bc8e3b;outline-offset:3px}label{display:flex;gap:10px;align-items:start;margin:24px 0}input{width:20px;height:20px;flex:none;accent-color:#243e33}</style>
<body><main><div class="brand">encircle.</div><h1>${title}</h1><p>${message}</p>${form ? '<form action="/encircle/auth/start" method="post"><label><input type="checkbox" name="consent" value="yes" required> I consent to calculating my Indiana territory from eligible outdoor rides (including start/end coordinates that may be hidden by Strava map privacy settings) and sharing derived scores with the organizer. Encircle will not publish raw GPS tracks.</label><button>Connect with Strava</button></form>' : ''}</main></body></html>`, {
    status, headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "strict-origin",
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://www.strava.com; frame-ancestors 'none'",
      ...(cookie ? {"Set-Cookie": cookie} : {}),
    }
  });
}
