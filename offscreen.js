// Service workers can't touch the clipboard, so this hidden page overwrites it after copied passwords expire.
chrome.runtime.onMessage.addListener((m) => {
  if (m?.target !== "offscreen" || m.type !== "clear") return;
  const ta = document.createElement("textarea");
  ta.value = " ";
  document.body.append(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
});
