const SERVICE_LABELS = new Map([
  ["01", "コールセンター 企画・運営・コンサルティング"],
  ["02", "BPO・アウトソーシング事業"],
  ["03", "営業戦略・営業代行 コンサルティング"],
  ["04", "人材派遣・職業紹介・人材育成コンサルティング"],
  ["05", "情報通信システム・ソフトウェア開発・ITコンサルティング"],
  ["other", "その他・複数のサービスについて"],
]);
const MAX_BODY_BYTES = 12 * 1024;
const UPSTREAM_TIMEOUT_MS = 7000;
const MAX_INQUIRY_LENGTH = 2000;
const TURNSTILE_ACTION = "contact";
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_\x60{}|~.-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

const TURNSTILE_ERROR_CODES = new Set([
  "missing-input-secret", "invalid-input-secret", "missing-input-response",
  "invalid-input-response", "bad-request", "timeout-or-duplicate", "internal-error",
]);
const OAUTH_ERROR_CODES = new Set([
  "invalid_client", "invalid_grant", "invalid_request", "invalid_scope",
  "unauthorized_client", "unsupported_grant_type", "invalid_resource",
  "temporarily_unavailable", "server_error",
]);
const ENTRA_ERROR_NUMBERS = new Set([700016, 7000215, 7000222, 90002]);
const GRAPH_ERROR_CODES = new Set([
  "InvalidAuthenticationToken", "ErrorAccessDenied", "Authorization_RequestDenied",
  "accessDenied", "ErrorMailboxNotEnabledForRESTAPI", "MailboxNotEnabledForRESTAPI",
  "ErrorInvalidUser", "ErrorInvalidRecipients", "ErrorInvalidRequest", "Request_ResourceNotFound",
  "ErrorItemNotFound", "TooManyRequests", "ErrorServerBusy", "ServiceUnavailable",
]);

function reply(status, code, headers = {}) {
  return Response.json(
    { ok: status === 202, code },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 405 ? { Allow: "POST" } : {}),
        ...headers,
      },
    },
  );
}

function isEmail(value) {
  if (typeof value !== "string" || value.length > 254 || CONTROL_CHARACTERS.test(value) || !EMAIL.test(value)) return false;
  const local = value.slice(0, value.indexOf("@"));
  return local.length <= 64 && !local.startsWith(".") && !local.endsWith(".") && !local.includes("..");
}

function textField(value, maximum) {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return "";
  const trimmed = value.trim();
  return trimmed.length <= maximum ? trimmed : "";
}

function validateFields(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const service = SERVICE_LABELS.get(payload.service);
  const company = textField(payload.company, 120);
  const name = textField(payload.name, 80);
  const tel = textField(payload.tel, 40).normalize("NFKC");
  const email = textField(payload.email, 254);
  const digits = tel.replace(/\D/g, "");
  if (!service || !company || !name || !isEmail(email) ||
      !/^\+?[0-9() .ー‐‑−-]+$/u.test(tel) || digits.length < 7 || digits.length > 20) return null;
  return { service, company, name, tel, email };
}

async function readPayload(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) throw new RangeError();
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new RangeError();
      }
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

async function post(url, headers, body) {
  const signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  // Workers on older compatibility dates may reject redirect: "error" before sending.
  const response = await fetch(url, { method: "POST", headers, body, redirect: "manual", signal });
  const isRedirect = response.status >= 300 && response.status < 400;
  return { response, signal, isRedirect };
}

function contactSummary(contact, inquiry) {
  return [
    "ご案内希望のサービス: " + contact.service,
    "会社名: " + contact.company,
    "お名前: " + contact.name,
    "電話番号: " + contact.tel,
    "メールアドレス: " + contact.email,
    "お問い合わせ内容:",
    inquiry.trim() ? inquiry : "未記入",
  ].join("\n");
}

function allowedCodes(codes, allowed) {
  return Array.isArray(codes) ? [...new Set(codes.filter(code => allowed.has(code)))] : [];
}

async function readDiagnosticJson(response, signal) {
  if (signal.aborted) return null;
  let onAbort;
  try {
    const deadline = new Promise(resolve => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return await Promise.race([readPayload(response), deadline]);
  } catch {
    return null;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function upstreamException(error, upstreamStatus) {
  if (error?.name === "TimeoutError") return "upstream_timeout";
  return upstreamStatus === undefined ? "transport_error" : "invalid_upstream_response";
}

async function sendMail(from, token, to, replyTo, subject, content) {
  try {
    const { response, signal, isRedirect } = await post(
      "https://graph.microsoft.com/v1.0/users/" + encodeURIComponent(from) + "/sendMail",
      { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      JSON.stringify({
        message: {
          subject,
          body: { contentType: "Text", content },
          toRecipients: [{ emailAddress: { address: to } }],
          replyTo: [{ emailAddress: { address: replyTo } }],
        },
        saveToSentItems: true,
      }),
    );
    if (response.status === 202) return { code: "accepted" };
    if (isRedirect) {
      return { code: "delivery_unknown", upstreamStatus: response.status, category: "unexpected_redirect" };
    }

    const uncertain = response.ok || response.status === 408 || response.status >= 500;
    const error = await readDiagnosticJson(response, signal);
    return {
      code: uncertain ? "delivery_unknown" : "send_failed",
      upstreamStatus: response.status,
      category: uncertain ? "acceptance_unknown" : response.status === 429 ? "throttled" : "send_rejected",
      providerCodes: allowedCodes([error?.error?.code], GRAPH_ERROR_CODES),
    };
  } catch (error) {
    // Graph may have accepted the request before the connection failed.
    return { code: "delivery_unknown", category: upstreamException(error) };
  }
}

export async function onRequest({ request, env }) {
  const reference = crypto.randomUUID();

  function fail(status, code, stage, category, { upstreamStatus, providerCodes } = {}) {
    const event = { reference, stage, status, category };
    const headers = {
      "X-Contact-Stage": stage,
      "X-Contact-Reference": reference,
      "X-Contact-Category": category,
    };
    if (Number.isInteger(upstreamStatus) && upstreamStatus >= 100 && upstreamStatus <= 599) {
      event.upstreamStatus = upstreamStatus;
      headers["X-Contact-Upstream-Status"] = String(upstreamStatus);
    }
    if (providerCodes?.length) event.providerCodes = providerCodes;
    try {
      console.warn(JSON.stringify(event));
    } catch {
      // Diagnostics are best effort.
    }
    return reply(status, code, headers);
  }

  const rejectRequest = (status, code) => fail(status, code, "request", code);
  if (request.method !== "POST") return rejectRequest(405, "method_not_allowed");
  const page = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin && origin !== page.origin) return rejectRequest(403, "origin_not_allowed");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return rejectRequest(415, "unsupported_media_type");
  }

  const { TENANT_ID, CLIENT_ID, CLIENT_SECRET, MAIL_FROM, MAIL_TO, TURNSTILE_SECRET_KEY } = env;
  if (![TENANT_ID, CLIENT_ID].every(value => typeof value === "string" && value.length === 36 && GUID.test(value)) ||
      typeof CLIENT_SECRET !== "string" || !CLIENT_SECRET.trim() ||
      typeof TURNSTILE_SECRET_KEY !== "string" || !TURNSTILE_SECRET_KEY.trim() ||
      !isEmail(MAIL_FROM) || !isEmail(MAIL_TO)) {
    return fail(503, "unavailable", "configuration", "configuration_error");
  }

  let payload;
  try {
    payload = await readPayload(request);
  } catch (error) {
    return error instanceof RangeError
      ? rejectRequest(413, "payload_too_large")
      : rejectRequest(400, "invalid_input");
  }
  const contact = validateFields(payload);
  if (!contact) return rejectRequest(400, "invalid_input");
  const suppliedInquiry = payload.message === undefined ? "" : payload.message;
  if (typeof suppliedInquiry !== "string") return rejectRequest(400, "invalid_input");
  const inquiry = suppliedInquiry.replace(/\r\n?/g, "\n");
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(inquiry)) {
    return rejectRequest(400, "invalid_input");
  }
  if (Array.from(inquiry).length > MAX_INQUIRY_LENGTH) return rejectRequest(400, "message_too_long");
  const turnstileToken = payload.turnstileToken;
  if (typeof turnstileToken !== "string" || !turnstileToken.trim() || turnstileToken.length > 2048) {
    return fail(403, "verification_failed", "turnstile", "invalid_token_shape");
  }

  let verificationStatus;
  try {
    const { response: verification, signal, isRedirect } = await post(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({ secret: TURNSTILE_SECRET_KEY, response: turnstileToken }),
    );
    verificationStatus = verification.status;
    if (isRedirect) {
      return fail(503, "unavailable", "turnstile", "unexpected_redirect", { upstreamStatus: verificationStatus });
    }
    const result = verification.ok
      ? await verification.json()
      : await readDiagnosticJson(verification, signal);
    const providerCodes = allowedCodes(result?.["error-codes"], TURNSTILE_ERROR_CODES);
    const verificationDetails = { upstreamStatus: verificationStatus, providerCodes };
    if (providerCodes.includes("missing-input-secret") || providerCodes.includes("invalid-input-secret")) {
      return fail(503, "unavailable", "turnstile", "verification_secret_invalid", verificationDetails);
    }
    if (!verification.ok || providerCodes.includes("internal-error")) {
      return fail(503, "unavailable", "turnstile", "verification_service_failure", verificationDetails);
    }
    if (result.success !== true) {
      return fail(403, "verification_failed", "turnstile", "challenge_rejected", verificationDetails);
    }
    if (result.action !== TURNSTILE_ACTION) {
      return fail(403, "verification_failed", "turnstile", "action_mismatch", verificationDetails);
    }
    if (result.hostname !== page.hostname) {
      return fail(403, "verification_failed", "turnstile", "hostname_mismatch", verificationDetails);
    }
  } catch (error) {
    return fail(503, "unavailable", "turnstile", upstreamException(error, verificationStatus), {
      upstreamStatus: verificationStatus,
    });
  }

  let token;
  let oauthStatus;
  try {
    const { response, signal, isRedirect } = await post(
      "https://login.microsoftonline.com/" + TENANT_ID + "/oauth2/v2.0/token",
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
    );
    oauthStatus = response.status;
    if (isRedirect) {
      return fail(503, "unavailable", "oauth", "unexpected_redirect", { upstreamStatus: oauthStatus });
    }
    if (!response.ok) {
      const error = await readDiagnosticJson(response, signal);
      const providerCodes = [
        ...allowedCodes([error?.error], OAUTH_ERROR_CODES),
        ...allowedCodes(error?.error_codes, ENTRA_ERROR_NUMBERS),
      ];
      let category = "token_request_rejected";
      if (providerCodes.includes(7000222)) {
        category = "secret_expired";
      } else if (providerCodes.includes(7000215) || providerCodes.includes("invalid_client")) {
        category = "credentials_rejected";
      }
      return fail(503, "unavailable", "oauth", category, { upstreamStatus: oauthStatus, providerCodes });
    }
    const result = await response.json();
    token = result.access_token;
    if (typeof token !== "string" || !token || /\s/.test(token)) {
      return fail(503, "unavailable", "oauth", "invalid_token_response", { upstreamStatus: oauthStatus });
    }
  } catch (error) {
    return fail(503, "unavailable", "oauth", upstreamException(error, oauthStatus), { upstreamStatus: oauthStatus });
  }

  const summary = contactSummary(contact, inquiry);
  const notification = await sendMail(
    MAIL_FROM, token, MAIL_TO, contact.email, "Revelknackサイトからのお問い合わせ", summary,
  );
  if (notification.code !== "accepted") {
    return fail(502, notification.code, "notification", notification.category, notification);
  }

  const confirmation = [
    contact.company,
    contact.name + " 様",
    "",
    "このたびはRevelknackへお問い合わせいただき、誠にありがとうございます。",
    "以下の内容で受け付けました。",
    "",
    summary,
    "",
    "内容を確認のうえ、担当者よりご連絡いたします。",
    "本メールは自動送信です。",
    "",
    "Revelknack",
    "https://revelknack.com/",
  ].join("\n");
  const confirmationResult = await sendMail(
    MAIL_FROM, token, contact.email, MAIL_TO, "【Revelknack】お問い合わせを受け付けました", confirmation,
  );
  if (confirmationResult.code === "accepted") return reply(202, "accepted");
  const code = confirmationResult.code === "send_failed" ? "accepted_reply_failed" : "accepted_reply_unknown";
  return fail(202, code, "confirmation", confirmationResult.category, confirmationResult);
}

