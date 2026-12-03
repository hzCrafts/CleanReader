(() => {
  if (globalThis.cleanReaderToggle) return;

  const xHosts = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com"]);
  const isX = xHosts.has(location.hostname);
  const isZhihu = location.hostname === "zhihu.com" || location.hostname.endsWith(".zhihu.com");
  const readView = '[data-testid="twitterArticleReadView"]';
  const bodySelector = '[data-testid="twitterArticleRichTextView"], .x-article-body, [data-testid="longformRichTextComponent"]';
  const articleRoute = /\/(?:article|articles)\/\d+\/?$/;
  const statusRoute = /\/status\/(\d+)\/?$/;
  const ignoredRegion = "aside, nav, footer, form, [role=navigation], [role=complementary], [role=contentinfo], [itemprop=author], .byline, .post-author, .Post-AuthorV2";
  const titleSelector = '[data-testid="twitter-article-title"], .x-article-title, h1, [role="heading"]';
  const blocks = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figure,hr";
  const allowed = new Set(("a b blockquote br caption code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img li mark ol p pre s section small span strong sub sup table tbody td th thead tr u ul").split(" "));
  const ignored = ignoredRegion + ", button, input, textarea, select, form, script, style, iframe, svg, canvas, template, nav, [role=button]:not(a), [role=toolbar], [hidden], [aria-hidden=true]:not(img)";
  const draftTags = {
    "longform-unstyled": "p",
    "longform-header-one": "h2",
    "longform-header-two": "h3",
    "longform-header-three": "h4",
    "longform-blockquote": "blockquote",
    "longform-code-block": "pre",
  };
  let currentDialog;
  let noticeTimer;

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }

  function shadowHost(css) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    return { host, root };
  }

  function httpUrl(value) {
    if (!value) return;
    try {
      const url = new URL(value, document.baseURI);
      if (["https:", "http:"].includes(url.protocol)) return url.href;
    } catch {
      return;
    }
  }

  function visible(node) {
    return node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
  }

  function firstVisible(root, selector) {
    return [...root.querySelectorAll(selector)].find(visible);
  }

  function findXArticle() {
    const articlePage = articleRoute.test(location.pathname);
    const statusId = location.pathname.match(statusRoute)?.[1];
    if (!articlePage && !statusId) return;
    const candidates = [
      ...Array.from(document.querySelectorAll(readView)).flatMap(view =>
        Array.from(view.querySelectorAll(bodySelector))
      ),
      ...(articlePage ? document.querySelectorAll(bodySelector) : []),
    ];
    const body = candidates.find(node => visible(node) && node.textContent.trim());
    if (body) {
      const scope = body.closest(readView) || body.closest("article, main") || body.parentElement;
      const title = [...scope.querySelectorAll(titleSelector)].find(node =>
        !body.contains(node) && node.textContent.trim() && visible(node)
      );
      return { body, scope, title, cover: true };
    }
    if (!statusId) return;

    const tweetSelector = 'article[data-testid="tweet"]';
    const posts = [...document.querySelectorAll(tweetSelector)].filter(visible);
    const scope = posts.find(post => [...post.querySelectorAll("a[href] time")].some(time =>
      time.closest(tweetSelector) === post &&
      time.closest("a").pathname.match(statusRoute)?.[1] === statusId
    )) || (posts.length === 1 ? posts[0] : undefined);
    if (!scope) return;

    const text = [...scope.querySelectorAll('[data-testid="tweetText"], .tweet-text')]
      .find(node => node.closest(tweetSelector) === scope && !node.closest('[data-testid="quoteTweet"]') && visible(node));
    const media = [...scope.querySelectorAll('[data-testid="tweetPhoto"] img, video')]
      .filter(node => node.closest(tweetSelector) === scope && !node.closest('[data-testid="quoteTweet"]') && visible(node));
    if (!text?.textContent.trim() && !media.length) return;
    return { body: text || scope, scope, media, untitled: true, mediaOnly: !text?.textContent.trim() };
  }

  function findZhihuArticle() {
    const path = location.pathname;
    if (/\/(?:p|article)\/\d+\/?$/.test(path)) {
      const body = firstVisible(document, ".Post-RichText, .Post-Main .RichText, .Post-NormalMain .RichText, [itemprop=articleBody]");
      if (body?.textContent.trim()) {
        const scope = body.closest(".Post-Main, .Post-NormalMain, article, main") || document;
        const title = firstVisible(scope, ".Post-Title, h1") || firstVisible(document, ".Post-Title, main h1");
        return { body, scope, title, cover: true };
      }
      return findWebArticle();
    }

    const question = path.match(/^\/question\/(\d+)(?:\/answer\/(\d+))?\/?$/);
    if (!question) return findWebArticle();
    const answerBodies = [...document.querySelectorAll(".AnswerItem .RichContent-inner, .QuestionAnswer-content .RichContent-inner, [itemprop=acceptedAnswer] [itemprop=text], [itemprop=suggestedAnswer] [itemprop=text]")]
      .filter(node => visible(node) && node.textContent.trim());
    const answerId = question[2];
    const requested = answerId && answerBodies.find(node => {
      const card = node.closest(".AnswerItem, [itemprop=acceptedAnswer], [itemprop=suggestedAnswer]");
      const url = httpUrl(card?.querySelector("meta[itemprop=url]")?.content);
      return (url && new URL(url, location.href).pathname.endsWith(`/answer/${answerId}`))
        || card?.matches(`[data-id="${answerId}"], [data-answer-id="${answerId}"]`);
    });
    const body = requested || (answerId
      ? firstVisible(document, ".QuestionAnswer-content .RichContent-inner") || (answerBodies.length === 1 ? answerBodies[0] : undefined)
      : answerBodies.find(node => node.getBoundingClientRect().bottom > innerHeight * 0.18) || answerBodies[0]);
    if (body) return { body, title: firstVisible(document, ".QuestionHeader-title, main h1, h1") };
  }

  function findWebArticle() {
    const selector = "article, [itemprop=articleBody], .article-body, .post-content, .entry-content, main, [role=main]";
    const candidates = new Set(document.querySelectorAll(selector));
    const paragraphs = [...document.querySelectorAll("p")].filter(node =>
      node.textContent.trim().length >= 45 && !node.closest(ignoredRegion) && visible(node)
    );
    for (const paragraph of paragraphs) {
      for (const node of [paragraph.parentElement, paragraph.parentElement?.parentElement]) {
        if (node && node !== document.body && node !== document.documentElement) candidates.add(node);
      }
    }

    let best;
    for (const body of candidates) {
      if (body.closest(ignoredRegion) || !visible(body)) continue;
      if (body.querySelectorAll("article, [role=article]").length > 1) continue;
      const semantic = body.matches("article, [itemprop=articleBody], .article-body, .post-content, .entry-content");
      const prose = [...body.querySelectorAll("p, blockquote")].filter(node => !node.closest(ignoredRegion) && visible(node));
      const lengths = prose.map(node => node.textContent.trim().length);
      const characters = lengths.reduce((total, length) => total + length, 0);
      const meaningful = lengths.filter(length => length >= 35).length;
      if (semantic ? characters < 65 || meaningful < 1 : characters < 180 || meaningful < 2) continue;
      const linked = [...body.querySelectorAll("p a, blockquote a")]
        .reduce((total, link) => total + link.textContent.trim().length, 0);
      if (linked > characters * 0.5) continue;
      const title = firstVisible(body, "h1");
      const score = lengths.reduce((total, length) => total + Math.min(length, 400), 0) +
        (semantic ? 100 : 0) + (title ? 30 : 0) - linked * 1.5;
      if (!best || score > best.score) best = { body, title, score };
    }
    if (!best) return;
    const { body } = best;
    const scope = body.closest("article, main, [role=main]") || body.parentElement;
    return { body, scope, title: best.title || firstVisible(scope, "h1") || firstVisible(document, "h1"), cover: true };
  }

  function findArticle() {
    if (isX) return findXArticle();
    if (isZhihu) return findZhihuArticle();
    return findWebArticle();
  }

  function waitForArticle() {
    const path = location.pathname;
    if (isX && !articleRoute.test(path) && !statusRoute.test(path)) return;
    const article = findArticle();
    if (article) return article;

    return new Promise(resolve => {
      let retry;
      const observer = new MutationObserver(() => {
        if (retry !== undefined) return;
        retry = setTimeout(() => {
          retry = undefined;
          const loaded = location.pathname === path && findArticle();
          if (loaded || location.pathname !== path) finish(loaded);
        }, 200);
      });
      const timeout = setTimeout(() => finish(location.pathname === path && findArticle()), 3500);
      function finish(loaded) {
        clearTimeout(timeout);
        clearTimeout(retry);
        observer.disconnect();
        resolve(loaded);
      }
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    });
  }

  function copyContent(source, copies, originals) {
    if (copies.has(source)) return copies.get(source);
    if (source.nodeType === Node.TEXT_NODE) {
      const copy = document.createTextNode(source.data);
      copies.set(source, copy);
      return copy;
    }
    if (source.nodeType !== Node.ELEMENT_NODE || source.matches(ignored)) return null;

    let tag = source.localName;
    const draftClass = Object.keys(draftTags).find(name => source.classList.contains(name));
    if (draftClass) tag = draftTags[draftClass];
    if (!draftClass && source.getAttribute("role") === "heading") {
      const level = source.getAttribute("aria-level");
      tag = /^[1-6]$/.test(level) ? `h${level}` : "h2";
    }
    if (source.matches('[data-testid="markdown-code-block"]') && !source.querySelector("pre")) tag = "pre";

    if (tag === "video") {
      const original = httpUrl(source.currentSrc || source.getAttribute("src"));
      const link = element("a", "embed-link", "在原文观看视频");
      link.href = original || location.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const poster = httpUrl(source.getAttribute("poster"));
      if (poster) {
        const image = element("img");
        image.src = poster;
        image.alt = "";
        link.prepend(image);
      }
      copies.set(source, link);
      return link;
    }

    const copy = element(allowed.has(tag) ? tag : "span");
    if (tag === "img") {
      const src = httpUrl(source.getAttribute("data-original") || source.getAttribute("data-src"))
        || httpUrl(source.currentSrc || source.getAttribute("src"));
      if (!src) return null;
      copy.src = src;
      copy.alt = source.alt || "";
      copy.decoding = "async";
      if (source.naturalWidth && source.naturalHeight) {
        copy.width = source.naturalWidth;
        copy.height = source.naturalHeight;
      }
    }
    if (tag === "a") {
      const href = httpUrl(source.getAttribute("href"));
      if (href) {
        copy.href = href;
        copy.target = "_blank";
        copy.rel = "noopener noreferrer";
      }
    }
    for (const attribute of ["lang", "dir", "start", "value", "colspan", "rowspan", "scope"]) {
      if (source.hasAttribute(attribute)) copy.setAttribute(attribute, source.getAttribute(attribute));
    }
    if (source.style) {
      if (/^(bold|[6-9]00)$/.test(source.style.fontWeight)) copy.classList.add("bold");
      if (source.style.fontStyle === "italic") copy.classList.add("italic");
      if (source.style.textDecorationLine.includes("line-through")) copy.classList.add("strike");
    }
    if (source.matches(".immersive-translate-target-translation-block-wrapper")) {
      copy.classList.add("translation-block");
    }
    if (source.matches(".immersive-translate-target-wrapper")) copy.classList.add("translation");
    if (source.matches(".immersive-translate-target-inner")) copy.classList.add("translation-text");
    copies.set(source, copy);
    originals.set(copy, source);
    syncChildren(source, copy, copies, originals);
    return copy;
  }

  function syncChildren(source, copy, copies, originals) {
    if (source.localName === "video" || source.localName === "img") return;
    const children = Array.from(source.childNodes, child => copyContent(child, copies, originals))
      .filter(Boolean);
    const keep = new Set(children);
    for (const child of Array.from(copy.childNodes)) {
      if (!keep.has(child)) child.remove();
    }
    let next = copy.firstChild;
    for (const child of children) {
      if (child === next) next = next.nextSibling;
      else copy.insertBefore(child, next);
    }
  }

  function getReadingAnchor(blockCopies, originals) {
    const readingLine = Math.min(125, innerHeight * 0.18);
    let best;
    for (const copy of blockCopies) {
      const rect = originals.get(copy).getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) continue;
      const distance = Math.abs(rect.top - readingLine);
      if (!best || distance < best.distance) best = { copy, distance };
    }
    return best?.copy;
  }

  function captureScroll(body) {
    const positions = new Map();
    for (let node = body; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) {
        positions.set(node, { top: node.scrollTop, left: node.scrollLeft });
      }
    }
    const page = document.scrollingElement;
    if (page) positions.set(page, { top: page.scrollTop, left: page.scrollLeft });
    return () => {
      for (const [node, position] of positions) {
        if (node.isConnected) node.scrollTo({ ...position, behavior: "instant" });
      }
    };
  }

  function button(label, action, accessibleLabel) {
    const node = element("button", "", label);
    node.type = "button";
    if (accessibleLabel) node.setAttribute("aria-label", accessibleLabel);
    node.addEventListener("click", action);
    return node;
  }

  function showNotice(css, message) {
    clearTimeout(noticeTimer);
    document.querySelector("[data-cleanreader-notice]")?.remove();
    const { host, root } = shadowHost(css);
    host.dataset.cleanreaderNotice = "";
    const notice = element("div", "notice", message);
    notice.setAttribute("role", "status");
    root.append(notice);
    document.body.append(host);
    noticeTimer = setTimeout(() => host.remove(), 3800);
  }

  function sectionHeadings(content) {
    return [...content.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(heading =>
      heading.textContent.trim() && !heading.closest("blockquote, figure")
    );
  }

  function updateSectionLabel({ heading, originalLabel, translatedLabel }) {
    const normalize = text => text.trim().replace(/\s+/g, " ");
    const translations = [...heading.querySelectorAll(".translation")];
    let original = normalize(heading.innerText || heading.textContent);
    let translated = "";
    if (translations.length) {
      const plain = heading.cloneNode(true);
      plain.querySelectorAll(".translation").forEach(wrapper => wrapper.remove());
      original = normalize(plain.textContent);
      translated = translations.map(wrapper => {
        const text = normalize(wrapper.querySelector(".translation-text")?.textContent || wrapper.textContent);
        return /^(?:正在翻译|翻译中|加载中|翻译失败)[.。… ]*$/.test(text) ? "" : text;
      }).filter(Boolean).join(" ");
    }

    if (originalLabel.textContent !== original) originalLabel.textContent = original;
    if (translatedLabel.textContent !== translated) translatedLabel.textContent = translated;
    translatedLabel.hidden = !translated || translated === original;
  }

  function buildOutline(headings, wideScreen) {
    if (!headings.length) return;

    const outline = element("details", "outline");
    const summary = element("summary", "", "文章目录");
    outline.open = wideScreen.matches;
    const nav = element("nav");
    nav.setAttribute("aria-label", "文章目录");
    const list = element("ol");
    const level = heading => Number(heading.tagName.slice(1));
    const firstLevel = Math.min(...headings.map(level));
    const sections = headings.map(heading => {
      heading.tabIndex = -1;
      const jump = button("", () => {
        if (!wideScreen.matches) outline.open = false;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start" });
      });
      const originalLabel = element("span", "chapter-original");
      const translatedLabel = element("span", "chapter-translation");
      const section = { heading, jump, originalLabel, translatedLabel };
      jump.append(originalLabel, translatedLabel);
      updateSectionLabel(section);
      const item = element("li");
      item.style.setProperty("--indent", Math.min(3, level(heading) - firstLevel));
      item.append(jump);
      list.append(item);
      return section;
    });
    const outlineList = element("div", "outline-list");
    const progress = element("div", "outline-progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", "阅读进度");
    nav.append(list);
    outlineList.append(progress, nav);
    outline.append(summary, outlineList);
    return { outline, progress, sections };
  }

  function openReader(css, articleData, path) {
    const { body, scope, title: sourceTitle, untitled, media, mediaOnly } = articleData;
    if (!body.isConnected || path !== location.pathname) return;
    const originalFocus = document.activeElement;
    const { host, root } = shadowHost(css);
    host.translate = false;
    host.classList.add("notranslate");
    const restoreScroll = captureScroll(body);
    const dialog = element("dialog", "reader");
    dialog.setAttribute("aria-label", "CleanReader 阅读模式");

    const article = element("article", "article");
    article.tabIndex = -1;
    article.autofocus = true;
    if (body.closest("[lang]")) article.lang = body.closest("[lang]").lang;
    if (!untitled) {
      const title = sourceTitle?.textContent.trim()
        || document.querySelector('meta[property="og:title"]')?.content.trim()
        || document.title.replace(/\s+[|/–-]\s+(?:X|知乎)\s*$/, "").trim();
      if (title && title !== "X") article.append(element("h1", "title", title));
    }

    const copies = new WeakMap();
    const originals = new WeakMap();
    if (sourceTitle && body.contains(sourceTitle)) copies.set(sourceTitle, null);
    const cover = articleData.cover && scope && [...scope.querySelectorAll('[data-testid="tweetPhoto"] img, img[src*="twimg.com/media/"], img.TitleImage, .TitleImage img')]
      .find(image => !body.contains(image) && visible(image)
        && (image.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (cover) {
      const image = copyContent(cover, copies, originals);
      if (image) {
        const figure = element("figure", "cover");
        figure.append(image);
        article.append(figure);
      }
    }

    const content = element("div", "content");
    if (!mediaOnly) {
      copies.set(body, content);
      if (untitled) {
        content.classList.add("tweet-content");
        originals.set(content, body);
      }
      syncChildren(body, content, copies, originals);
    }
    article.append(content);
    for (const source of media || []) {
      if (!mediaOnly && body.contains(source)) continue;
      const copy = copyContent(source, copies, originals);
      if (copy) {
        const figure = element("figure");
        figure.append(copy);
        article.append(figure);
      }
    }
    const findBlocks = () => untitled && !mediaOnly ? [content] : [...content.querySelectorAll(blocks)];
    let blockCopies = findBlocks();
    const anchor = body.getBoundingClientRect().top < 0 ? getReadingAnchor(blockCopies, originals) : undefined;
    const wideScreen = matchMedia("(min-width: 64rem)");
    const layout = element("div", "reader-frame");
    layout.append(article);
    let tableOfContents;
    let activeSection;

    function refreshOutline() {
      const headings = sectionHeadings(content);
      const sections = tableOfContents?.sections || [];
      if (headings.length === sections.length && headings.every((node, i) => node === sections[i].heading)) {
        for (const section of sections) updateSectionLabel(section);
        return;
      }

      const wasOpen = tableOfContents?.outline.open;
      tableOfContents?.outline.remove();
      activeSection = undefined;
      tableOfContents = buildOutline(headings, wideScreen);
      layout.classList.toggle("with-outline", Boolean(tableOfContents));
      if (tableOfContents) {
        if (wasOpen !== undefined) tableOfContents.outline.open = wasOpen;
        layout.prepend(tableOfContents.outline);
      }
    }

    refreshOutline();
    wideScreen.addEventListener("change", syncOutlineLayout);
    dialog.append(layout);
    root.append(dialog);

    function syncOutlineLayout() {
      if (tableOfContents) tableOfContents.outline.open = wideScreen.matches;
    }

    const readingLine = () => (parseFloat(getComputedStyle(dialog).scrollPaddingTop) || 32) + 16;
    const syncProgress = () => {
      if (!tableOfContents) return;

      const { progress, sections } = tableOfContents;
      const max = dialog.scrollHeight - dialog.clientHeight;
      const fraction = max > 0 ? Math.min(1, Math.max(0, dialog.scrollTop / max)) : 1;
      progress.style.setProperty("--reading-progress", fraction);
      progress.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
      const atEnd = max > 0 && dialog.scrollTop >= max - 1;
      const cutoff = readingLine();
      const current = atEnd ? sections.at(-1) : sections.findLast(({ heading }) =>
        heading.getBoundingClientRect().top <= cutoff
      );
      if (current === activeSection) return;
      activeSection?.jump.removeAttribute("aria-current");
      current?.jump.setAttribute("aria-current", "location");
      activeSection = current;
    };
    // Scroll the live X article so viewport-based translators can process newly visible paragraphs.
    let originalAnchor;
    let scrollFrame;
    function handleScroll() {
      if (scrollFrame !== undefined) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = undefined;
        syncProgress();
        const cutoff = readingLine();
        const visible = blockCopies.find(block => {
          const rect = block.getBoundingClientRect();
          return rect.width && rect.bottom > cutoff && rect.top < dialog.clientHeight;
        });
        const source = originals.get(visible);
        if (!source?.isConnected || source === originalAnchor) return;
        originalAnchor = source;
        source.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
      });
    }

    const sourceChanges = new MutationObserver(records => {
      const changedParents = new Set();
      for (const { target, type } of records) {
        if (!body.contains(target)) continue;
        const copy = copies.get(target);
        if (!copy) continue;
        if (type === "characterData") copy.data = target.data;
        else changedParents.add(target);
      }
      for (const source of changedParents) syncChildren(source, copies.get(source), copies, originals);
      if (changedParents.size) blockCopies = findBlocks();
      refreshOutline();
      syncProgress();
    });
    const dimensions = new ResizeObserver(syncProgress);
    const routeCheck = setInterval(() => {
      if (!host.isConnected || !body.isConnected || location.pathname !== path) dismiss();
    }, 350);

    function dismiss() {
      if (dialog.open) dialog.close();
      clearInterval(routeCheck);
      dimensions.disconnect();
      sourceChanges.disconnect();
      if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
      wideScreen.removeEventListener("change", syncOutlineLayout);
      host.remove();
      if (originalAnchor && location.pathname === path) restoreScroll();
      if (currentDialog === dialog) {
        currentDialog = undefined;
        if (originalFocus?.isConnected) originalFocus.focus({ preventScroll: true });
      }
    }

    dialog.addEventListener("cancel", event => event.preventDefault());
    dialog.addEventListener("close", dismiss, { once: true });
    dialog.addEventListener("scroll", handleScroll, { passive: true });
    sourceChanges.observe(body, { childList: true, subtree: true, characterData: true });
    document.body.append(host);
    dialog.showModal();
    currentDialog = dialog;
    dimensions.observe(article);
    dimensions.observe(dialog);
    if (anchor) anchor.scrollIntoView({ block: "start" });
    handleScroll();
  }

  globalThis.cleanReaderToggle = async css => {
    if (currentDialog?.open) {
      currentDialog.close();
      return;
    }
    const path = location.pathname;
    const article = await waitForArticle();
    if (path !== location.pathname) return;
    if (!article) {
      showNotice(css, isX
        ? "请打开完整的推文或长文详情页，等正文加载后再点击 CleanReader。"
        : "暂未找到可阅读的正文。请打开文章或回答详情，等正文加载后再试。");
      return;
    }
    document.querySelector("[data-cleanreader-notice]")?.remove();
    openReader(css, article, path);
  };
})();
