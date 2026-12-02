const tokenCode = document.getElementById("verify-token-code");
const stateBox = document.getElementById("verify-state-box");
const verifyForm = document.getElementById("verify-form");
const nameInput = document.getElementById("verify-name");
const emailInput = document.getElementById("verify-email");
const pinInput = document.getElementById("verify-pin");
const resultCode = document.getElementById("verify-result-code");

const token = tokenCode?.textContent?.trim() || "";

async function loadState() {
  if (!token) {
    if (stateBox) stateBox.textContent = "Missing verification token in URL.";
    return;
  }
  const res = await fetch(`/api/verify/${encodeURIComponent(token)}`, {
    method: "GET",
    credentials: "same-origin",
  });
  const data = await res.json();
  if (!res.ok) {
    if (stateBox) stateBox.textContent = data.error || `HTTP ${res.status}`;
    return;
  }
  if (stateBox) {
    stateBox.textContent = `mode=${data.security_mode} | agent=${data.agent_name} | status=${data.status} | has_owner_session=${String(data.has_owner_session)}`;
  }
  if (data.issued_to_name && nameInput && !nameInput.value) {
    nameInput.value = data.issued_to_name;
  }
  if (data.issued_to_email && emailInput && !emailInput.value) {
    emailInput.value = data.issued_to_email;
  }
}

verifyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    name: nameInput?.value?.trim() || "",
    email: emailInput?.value?.trim() || "",
    owner_pin: pinInput?.value?.trim() || "",
  };
  const res = await fetch(`/api/verify/${encodeURIComponent(token)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (resultCode) {
    resultCode.textContent = JSON.stringify(
      { http_status: res.status, ...data },
      null,
      2
    );
  }
});

void loadState();
