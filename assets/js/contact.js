(() => {
  const form = document.querySelector("#contact-dialog form");
  if (!form) return;

  const widget = form.querySelector("[data-turnstile-site-key]");
  const status = form.querySelector("[role='status']");
  const submit = form.querySelector("button[type='submit']");
  const fields = Array.from(form.querySelectorAll("select, input, textarea"));
  const message = form.elements.namedItem("message");
  const messageLengthError = "お問い合わせ内容は2,000文字以内で入力してください。";

  function validateMessage() {
    const normalized = message.value.replace(/\r\n?/g, "\n");
    message.setCustomValidity(Array.from(normalized).length > 2000 ? messageLengthError : "");
    return normalized;
  }

  message.addEventListener("input", validateMessage);
  const siteKey = widget.dataset.turnstileSiteKey.trim();
  if (!siteKey) return;

  const acceptanceMessages = new Map([
    ["accepted", "お問い合わせを受け付けました。"],
    ["accepted_reply_failed", "お問い合わせを受け付けました。確認メールは送信できませんでした。お問い合わせの再送は不要です。"],
    ["accepted_reply_unknown", "お問い合わせを受け付けました。確認メールの送信結果を確認できませんでした。お問い合わせの再送は不要です。"],
  ]);
  const sendFailedMessage = "送信できませんでした。時間をおいて再度お試しください。";
  const rejectionMessages = new Map([
    ["message_too_long", { status: 400, message: messageLengthError }],
    ["invalid_input", { status: 400, message: "電話番号やメールアドレスなど、入力内容をご確認ください。" }],
    ["verification_failed", { status: 403, message: "送信前の確認をやり直してから、もう一度送信してください。" }],
    ["origin_not_allowed", { status: 403, message: sendFailedMessage }],
    ["method_not_allowed", { status: 405, message: sendFailedMessage }],
    ["payload_too_large", { status: 413, message: sendFailedMessage }],
    ["unsupported_media_type", { status: 415, message: sendFailedMessage }],
    ["send_failed", { status: 502, message: sendFailedMessage }],
    ["unavailable", { status: 503, message: sendFailedMessage }],
  ]);

  let widgetId;
  let loading = false;
  let token = "";
  let busy = false;
  let accepted = false;

  function updateButton() {
    submit.disabled = busy || accepted || !token;
    submit.textContent = busy ? "送信中…" : "送信する";
  }

  function clearToken() {
    token = "";
    updateButton();
  }

  function renderWidget() {
    widgetId = window.turnstile.render(widget, {
      sitekey: siteKey,
      action: "contact",
      size: "compact",
      "response-field": false,
      "refresh-expired": "auto",
      "refresh-timeout": "auto",
      callback(value) {
        token = value;
        updateButton();
        if (status.dataset.phase === "verification") showTurnstileStatus("確認が完了しました。");
      },
      "expired-callback"() {
        clearToken();
        if (!busy) showTurnstileStatus("確認の有効期限が切れました。再確認をお待ちください。", "verification");
      },
      "timeout-callback"() {
        clearToken();
        if (!busy) showTurnstileStatus("確認が時間切れになりました。再確認をお待ちください。", "verification");
      },
      "error-callback"() {
        clearToken();
        if (!busy) showTurnstileStatus("確認を完了できませんでした。再確認をお待ちください。", "verification");
        return true;
      },
    });
  }

  function showStatus(message, phase = "") {
    status.textContent = message;
    status.dataset.phase = phase;
  }

  function showTurnstileStatus(message, phase = "") {
    if (!accepted && status.dataset.phase !== "delivery-unknown") showStatus(message, phase);
  }

  function showUnknownReceipt() {
    showStatus("受付結果を確認できませんでした。重複を避けるため、すぐに再送しないでください。", "delivery-unknown");
  }

  function prepareWidget() {
    // The async SDK is available after script.onload. Its ready() API rejects async loading.
    loading = false;
    try {
      renderWidget();
    } catch {
      showTurnstileStatus("確認を表示できませんでした。フォームを閉じて開き直してください。");
    }
  }

  function loadWidget() {
    if (widgetId !== undefined || loading) return;
    showTurnstileStatus("送信前の確認を読み込んでいます。", "verification");
    loading = true;
    if (window.turnstile) {
      prepareWidget();
      return;
    }

    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = prepareWidget;
    script.onerror = () => {
      loading = false;
      script.remove();
      showTurnstileStatus("確認を読み込めませんでした。フォームを閉じて開き直してください。");
    };
    document.head.append(script);
  }

  // After a successful submission, replace the form with a short completion view
  // and a close button. Closing the dialog brings the empty form back.
  const dialog = form.closest("dialog");
  const done = document.createElement("div");
  const doneText = document.createElement("p");
  const doneClose = document.createElement("button");
  done.className = "contact-done";
  done.hidden = true;
  doneText.setAttribute("role", "status");
  doneClose.type = "button";
  doneClose.className = "button";
  doneClose.textContent = "閉じる";
  done.append(doneText, doneClose);
  form.after(done);

  function showDone(text) {
    form.hidden = true;
    done.hidden = false;
    doneText.textContent = text;
    doneClose.focus();
  }

  doneClose.addEventListener("click", () => dialog?.close());
  dialog?.addEventListener("close", () => {
    if (done.hidden) return;
    done.hidden = true;
    form.hidden = false;
    accepted = false;
    updateButton();
    if (token) showStatus("");
    else showStatus("送信前の確認を読み込んでいます。", "verification");
  });

  document.querySelectorAll("[data-contact]").forEach(button => button.addEventListener("click", loadWidget));

  form.addEventListener("input", () => {
    if (!accepted) return;
    accepted = false;
    updateButton();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const inquiry = validateMessage();
    if (busy || !token || accepted || !form.reportValidity()) return;

    const payload = Object.fromEntries(new FormData(form));
    payload.message = inquiry;
    payload.turnstileToken = token;
    busy = true;
    clearToken();
    fields.forEach(field => { field.disabled = true; });
    showStatus("送信しています。");

    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(35000),
      });
      const result = await response.json().catch(() => null);
      const acceptanceMessage = response.status === 202 && result?.ok === true
        ? acceptanceMessages.get(result.code)
        : undefined;
      const rejection = result?.ok === false ? rejectionMessages.get(result.code) : undefined;
      if (acceptanceMessage) {
        accepted = true;
        form.reset();
        showStatus(acceptanceMessage);
        showDone(acceptanceMessage);
      } else if (rejection && response.status === rejection.status) {
        showStatus(rejection.message);
      } else {
        showUnknownReceipt();
      }
    } catch {
      showUnknownReceipt();
    } finally {
      busy = false;
      fields.forEach(field => { field.disabled = false; });
      clearToken();
      try {
        window.turnstile.reset(widgetId);
      } catch {
        widgetId = undefined;
        widget.replaceChildren();
        showTurnstileStatus(status.textContent + " 確認を再開するにはフォームを閉じて開き直してください。");
      }
    }
  });
})();

