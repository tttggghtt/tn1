import { gitHubClient, GitHubError } from "./github.js";

const sessionCookie = "__Host-quiz-admin";
const oauthCookie = "__Host-quiz-oauth";
const sessionSeconds = 3600;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const oauthErrors = new Set([
  "access_denied", "bad_verification_code", "incorrect_client_credentials", "incorrect_code_verifier",
  "redirect_uri_mismatch", "unverified_user_email"
]);

function safeOAuthError(value) {
  if (typeof value !== "string" || !value) return undefined;
  return oauthErrors.has(value) ? value : "unknown_oauth_error";
}

export class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function adminHeaders() {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
}

function cookie(request, name) {
  return request.headers.get("Cookie")?.split(/;\s*/).find(part => part.startsWith(name + "="))?.slice(name.length+1);
}

function setCookie(name, value, age) {
  return `${name}=${value}; Max-Age=${age}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function redirect(location, headerCookie) {
  const headers = adminHeaders();
  headers.set("Location", location);
  if (headerCookie) headers.append("Set-Cookie", headerCookie);
  return new Response(null, {status:303, headers});
}

function base64url(value) {
  return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
}

function bytes(encoded) {
  return Uint8Array.from(atob(encoded.replace(/-/g,"+").replace(/_/g,"/")), char => char.charCodeAt(0));
}

function sessionKey(env) {
  return crypto.subtle.importKey("raw", encoder.encode(env.ADMIN_SESSION_SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["sign","verify"]);
}

function validIdentity(user) {
  return Number.isSafeInteger(user?.id) && user.id > 0 &&
    typeof user.login === "string" && /^[a-z0-9-]{1,39}$/i.test(user.login);
}

async function requirePermission(user, env, github) {
  if (!validIdentity(user)) {
    throw new AdminError(403,"Tài khoản GitHub chưa được cấp quyền quản trị kho đề.");
  }
  if (!env.ADMIN_GITHUB_IDS.split(/[,\s]+/).includes(String(user.id))) {
    if (env.STAFF_GITHUB_IDS?.split(/[,\s]+/).includes(String(user.id))) return {...user,role:"staff"};
    throw new AdminError(403,"Tài khoản GitHub chưa được cấp quyền quản trị kho đề.");
  }
  const permission = await github("/collaborators/" + user.login + "/permission").catch(error => {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  });
  if (permission?.user?.id !== user.id || !["admin","write"].includes(permission.permission)) {
    throw new AdminError(403,"Tài khoản GitHub cần quyền ghi vào repo kho đề.");
  }
  return {...user,role:"admin"};
}

export async function requireSession(request, env, github) {
  const token = cookie(request, sessionCookie);
  let user;
  if (/^[a-zA-Z0-9_-]{1,500}\.[a-zA-Z0-9_-]{43}$/.test(token || "")) {
    const [data, signature] = token.split(".");
    try {
      const rawSignature = bytes(signature);
      if (base64url(rawSignature) === signature &&
          await crypto.subtle.verify("HMAC", await sessionKey(env), rawSignature, encoder.encode(data))) {
        user = JSON.parse(decoder.decode(bytes(data)));
      }
    } catch {
      throw new AdminError(401,"Phiên quản trị đã hết hạn. Hãy đăng nhập lại.");
    }
  }
  if (!Number.isSafeInteger(user?.exp) || user.exp <= Date.now()) {
    throw new AdminError(401,"Hãy đăng nhập GitHub để quản lý kho đề.");
  }
  return requirePermission(user, env, github);
}

export async function beginLogin(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.SUBMIT_RATE_LIMIT && !(await env.SUBMIT_RATE_LIMIT.limit({key:"admin-login:" + ip})).success) {
    throw new AdminError(429,"Bạn đã thử đăng nhập nhiều lần. Hãy thử lại sau một phút.");
  }
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
  const params = new URLSearchParams({client_id:env.GITHUB_OAUTH_CLIENT_ID, redirect_uri:env.ADMIN_ORIGIN + "/admin/callback",
    state, code_challenge:challenge, code_challenge_method:"S256", scope:""});
  return redirect("https://github.com/login/oauth/authorize?" + params, setCookie(oauthCookie,state + "." + verifier,600));
}

export async function finishLogin(request, env, github) {
  let stage = "callback";
  let reason, oauthError, tokenStatus;
  try {
    const {searchParams} = new URL(request.url);
    const code = searchParams.get("code");
    const pending = cookie(request,oauthCookie);
    if (!code) {
      reason = "missing_code";
      oauthError = safeOAuthError(searchParams.get("error"));
      throw new AdminError(401,"Phiên đăng nhập không hợp lệ.");
    }
    if (!/^[a-zA-Z0-9_-]{43}\.[a-zA-Z0-9_-]{43}$/.test(pending || "")) {
      reason = pending ? "invalid_cookie" : "missing_cookie";
      throw new AdminError(401,"Phiên đăng nhập không hợp lệ.");
    }
    const [state, verifier] = pending.split(".");
    if (state !== searchParams.get("state")) {
      reason = "state_mismatch";
      throw new AdminError(401,"Phiên đăng nhập không hợp lệ.");
    }
    stage = "token_exchange";
    const response = await fetch("https://github.com/login/oauth/access_token",{
      method:"POST", headers:{Accept:"application/json"}, redirect:"manual", signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({client_id:env.GITHUB_OAUTH_CLIENT_ID, client_secret:env.GITHUB_OAUTH_CLIENT_SECRET,
        code, redirect_uri:env.ADMIN_ORIGIN + "/admin/callback", code_verifier:verifier})
    });
    const payload = await response.json().catch(() => null);
    const token = payload?.access_token;
    if (!response.ok || typeof token !== "string" || !token) {
      tokenStatus = response.status;
      oauthError = safeOAuthError(payload?.error);
      reason = !response.ok ? "http_error" : payload === null ? "invalid_response" : "missing_token";
      throw new AdminError(401,"GitHub chưa xác nhận đăng nhập.");
    }
    stage = "github_user";
    const identity = await gitHubClient(null,token)("/user");
    stage = "permissions";
    const {login,id} = await requirePermission(identity,env,github);
    stage = "session";
    const data = base64url(encoder.encode(JSON.stringify({login,id,exp:Date.now() + sessionSeconds*1000})));
    const signature = base64url(await crypto.subtle.sign("HMAC",await sessionKey(env),encoder.encode(data)));
    const result = redirect("/admin",setCookie(oauthCookie,"",0));
    result.headers.append("Set-Cookie",setCookie(sessionCookie,data + "." + signature,sessionSeconds));
    return result;
  } catch (error) {
    const denied = error instanceof AdminError && error.status === 403;
    const httpStatus = error instanceof GitHubError ? error.status : tokenStatus;
    // OAuth responses and exception messages can contain credentials or callback parameters.
    console.error("GitHub OAuth callback failed", {
      stage, reason: reason ?? (denied ? "permission_denied" : undefined),
      status: error instanceof AdminError ? error.status : undefined, httpStatus, oauthError,
      errorType: error instanceof GitHubError ? "GitHubError" : error instanceof AdminError ? "AdminError" :
        error instanceof Error ? error.name : "UnknownError"
    });
    return redirect("/admin?login=" + (denied ? "denied" : "retry"),setCookie(oauthCookie,"",0));
  }
}

export function endSession(headers) {
  headers.append("Set-Cookie",setCookie(sessionCookie,"",0));
  return new Response(null,{status:204,headers});
}
