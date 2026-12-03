const defaultTitle = "CleanReader · 切换阅读模式";
const pending = new Set();

async function showAction(tabId, message = "") {
  await Promise.all([
    chrome.action.setTitle({ tabId, title: message || defaultTitle }),
    chrome.action.setBadgeText({ tabId, text: message ? "!" : "" }),
  ]);
}

chrome.action.onClicked.addListener(async ({ id: tabId, url }) => {
  if (!tabId || pending.has(tabId)) return;
  pending.add(tabId);
  try {
    const page = url && new URL(url);
    if (!page || !["https:", "http:"].includes(page.protocol)) {
      await showAction(tabId, "请先打开网页正文");
      return;
    }

    await showAction(tabId);
    const response = await fetch(chrome.runtime.getURL("reader.css"));
    if (!response.ok) throw new Error("Cannot load reader.css");
    const css = await response.text();
    const target = { tabId };
    await chrome.scripting.executeScript({ target, files: ["reader.js"] });
    await chrome.scripting.executeScript({
      target,
      func: stylesheet => globalThis.cleanReaderToggle(stylesheet),
      args: [css],
    });
  } catch (error) {
    console.warn("CleanReader", error);
    await showAction(tabId, "无法开启阅读模式，请重新打开文章后重试").catch(() => {});
  } finally {
    pending.delete(tabId);
  }
});
