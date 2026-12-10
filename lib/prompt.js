function applyPrompt(text, { persona = "", vendors = [] } = {}) {
  const trimmed = String(text || "").trim().replace(/\s+/g, " ").slice(0, 2000);
  if (!trimmed) {
    return { scope: "personal", reply: "Type what you want your assistant to learn or correct.", persona, vendor: null };
  }
  if (/\b(send|email|reply|forward)\b/i.test(trimmed) && /[^\s@]+@[^\s@]+\.[^\s@]+/.test(trimmed)) {
    return {
      scope: "blocked",
      reply: "I did not send that. Your assistant never sends, replies, or forwards email.",
      persona,
      vendor: null,
    };
  }
  if (/^(?:please\s+)?(?:learn|read)\b.*\b(inbox|sent|emails?|mail)\b/i.test(trimmed)) {
    return {
      scope: "mail",
      reply: "",
      persona,
      vendor: null,
    };
  }
  const vendor = parseVendor(trimmed);
  if (vendor) {
    const exists = vendors.some((row) => String(row.name || "").toLowerCase() === vendor.name.toLowerCase());
    if (exists) {
      return {
        scope: "vendors",
        reply: `${vendor.name} is already on the Sunseeker vendor list. Every account shares that list.`,
        persona,
        vendor: null,
      };
    }
    return {
      scope: "vendors",
      reply: `Added ${vendor.name} to the Sunseeker vendor list. Every property manager uses this same list.`,
      persona,
      vendor,
    };
  }
  const next = mergePersona(persona, trimmed);
  return {
    scope: "personal",
    reply: `Saved on your assistant only. ${next.action} The Sunseeker vendor list was not changed.`,
    persona: next.persona,
    vendor: null,
  };
}

function parseVendor(text) {
  const match = text.match(/^(?:please\s+)?(?:add|new)\s+vendor\s+(.+)$/i)
    || text.match(/^(?:please\s+)?add\s+(.+?)\s+to (?:the )?(?:sunseeker )?vendor list\.?$/i);
  if (!match) return null;
  const parts = match[1].split(/[|,]/).map((part) => part.trim()).filter(Boolean);
  const name = (parts[0] || "").slice(0, 120);
  if (name.length < 2 || /@/.test(name)) return null;
  const rest = parts.slice(1);
  const email = rest.find((part) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part)) || "";
  const phone = rest.find((part) => part !== email && /\d{3}/.test(part)) || "";
  const trade = rest.find((part) => part !== email && part !== phone) || "";
  return { name, trade: trade.slice(0, 80), phone: phone.slice(0, 40), email: email.slice(0, 120) };
}

function mergePersona(persona, text) {
  const lines = String(persona || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const forget = text.match(/^(?:please\s+)?(?:forget|drop)\s+(.+)$/i);
  if (forget) {
    const phrase = forget[1].trim().toLowerCase();
    const kept = lines.filter((line) => !line.toLowerCase().includes(phrase));
    if (kept.length === lines.length) {
      return { persona: lines.join("\n"), action: "I didn't find that on your assistant, so nothing changed." };
    }
    return { persona: kept.join("\n"), action: "I removed that from your assistant." };
  }
  if (lines.some((line) => line.toLowerCase() === text.toLowerCase())) {
    return { persona: lines.join("\n"), action: "Your assistant already follows that." };
  }
  lines.push(text);
  while (lines.join("\n").length > 4000 && lines.length > 1) lines.shift();
  return { persona: lines.join("\n").slice(0, 4000), action: "I'll follow this on your account from now on." };
}

module.exports = { applyPrompt, parseVendor };
