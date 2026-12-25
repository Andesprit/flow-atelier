/* In a page that a pane of Atelier shows: tell the pane where the page is and what goes wrong
   in it, and let the person point at something. It does nothing in a page by itself. */
(() => {
  if (window.parent === window || window.parent !== window.top) return;
  let pane = null; // The origin of the page around this one, known once it speaks.
  const waiting = [];
  const tell = (kind, about) => {
    const said = { atelier: kind, ...about };
    if (pane) window.parent.postMessage(said, pane);
    else if (waiting.length < 50) waiting.push(said);
  };

  // --- Where the page is ---------------------------------------------------------------

  const place = () => tell("place", { path: location.pathname + location.search + location.hash, title: document.title });
  for (const name of ["pushState", "replaceState"]) {
    const plain = history[name];
    history[name] = function (...given) {
      const done = plain.apply(this, given);
      place();
      return done;
    };
  }
  addEventListener("popstate", place);
  addEventListener("hashchange", place);
  addEventListener("load", place);

  // --- What goes wrong -------------------------------------------------------------------

  const text = (one) => {
    if (one instanceof Error) return one.stack || String(one);
    if (typeof one !== "object" || one === null) return String(one);
    try { return JSON.stringify(one); } catch { return String(one); }
  };
  const wrong = (said) => tell("wrong", { text: said.slice(0, 2000) });
  addEventListener("error", (event) => {
    const from = event.target;
    if (from instanceof Element) wrong(`Could not load ${from.src || from.href || from.localName}`);
    else wrong(event.error ? text(event.error) : `${event.message} (${event.filename}:${event.lineno})`);
  }, true);
  addEventListener("unhandledrejection", (event) => wrong(`Not handled: ${text(event.reason)}`));
  const plain = console.error;
  console.error = function (...given) {
    plain.apply(this, given);
    const [first, ...rest] = given;
    // React and others put the values where the text says %s.
    const whole = typeof first === "string" ? first.replace(/%[sdifoOc]/g, (at) => (rest.length ? (at === "%c" ? (rest.shift(), "") : text(rest.shift())) : at)) : text(first);
    wrong([whole, ...rest.map(text)].join(" "));
  };

  // --- Pointing ----------------------------------------------------------------------------

  const quote = (name) => (window.CSS && CSS.escape ? CSS.escape(name) : name);

  /** The shortest way to name an element that only it has. */
  function selector(element) {
    const parts = [];
    for (let at = element; at && at !== document.documentElement; at = at.parentElement) {
      if (at.id && document.querySelectorAll(`#${quote(at.id)}`).length === 1) {
        parts.unshift(`#${quote(at.id)}`);
        break;
      }
      const test = at.getAttribute("data-testid");
      let part = test ? `[data-testid="${test.replace(/["\\]/g, "\\$&")}"]` : at.localName;
      if (!test) {
        // Names made by a tool say nothing to a reader.
        const said = [...at.classList].filter((name) => /^[a-zA-Z][\w-]*$/.test(name) && !/\d{3}|__|^(css|sc)-/.test(name)).slice(0, 2);
        part += said.map((name) => `.${quote(name)}`).join("");
      }
      const same = at.parentElement ? [...at.parentElement.children].filter((one) => one.matches(part)) : [];
      if (same.length > 1) part += `:nth-child(${[...at.parentElement.children].indexOf(at) + 1})`;
      parts.unshift(part);
      if (document.querySelectorAll(parts.join(" > ")).length === 1) break;
    }
    return parts.join(" > ");
  }

  const local = (file) => {
    const path = String(file).replace(/^https?:\/\/[^/]+/, "").replace(/^\/@fs/, "").replace(/[?#].*$/, "");
    return /node_modules|\/@|\.vite\//.test(path) ? "" : path.replace(/^\/(?=(src|app|pages|components|lib)\/)/, "");
  };

  /** Which part of the site's code made an element, as far as its framework tells. */
  function made(element) {
    const names = [];
    let file = "";
    for (let at = element; at && !names.length; at = at.parentElement) {
      const key = Object.keys(at).find((name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"));
      for (let fiber = key && at[key]; fiber && names.length < 4; fiber = fiber.return) {
        const { type } = fiber;
        if (!file && fiber._debugSource) file = `${local(fiber._debugSource.fileName)}:${fiber._debugSource.lineNumber}`;
        if (!file && fiber._debugStack) {
          for (const line of String(fiber._debugStack.stack || "").split("\n").slice(1)) {
            const found = /(https?:\/\/[^\s)]+?):\d+:\d+\)?$/.exec(line.trim());
            if (found && (file = local(found[1]))) break;
          }
        }
        const name = typeof type === "function" ? type.displayName || type.name : type && type.render && (type.displayName || type.render.name);
        if (name && name.length > 1) names.push(name);
      }
      const vue = at.__vueParentComponent;
      for (let one = vue; one && names.length < 4; one = one.parent) {
        const name = one.type.name || one.type.__name;
        if (!file && one.type.__file) file = one.type.__file;
        if (name) names.push(name);
      }
      const svelte = at.__svelte_meta && at.__svelte_meta.loc;
      if (svelte) { file = `${svelte.file}:${svelte.line}`; names.push(svelte.file.split("/").pop()); }
    }
    return { names, file };
  }

  function described(element) {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const copy = element.cloneNode(true);
    let html = copy.outerHTML;
    if (html.length > 1200) {
      // The element itself matters more than all that is in it.
      copy.querySelectorAll("*").forEach((one) => { if (one.children.length === 0 && one.outerHTML.length > 200) one.textContent = "…"; });
      html = `${copy.outerHTML.slice(0, 1200)}…`;
    }
    return {
      selector: selector(element), tag: element.localName, text: (element.innerText || element.getAttribute("aria-label") || element.alt || "").trim().replace(/\s+/g, " ").slice(0, 160),
      html, ...made(element), path: location.pathname + location.search + location.hash,
      size: [Math.round(box.width), Math.round(box.height)], window: [innerWidth, innerHeight],
      style: { font: `${style.fontSize} ${style.fontWeight}`, color: style.color, background: style.backgroundColor, padding: style.padding, margin: style.margin, display: style.display },
    };
  }

  let mark = null;
  let under = null;
  const show = (element) => {
    under = element;
    if (!mark) return;
    if (!element) { mark.style.display = "none"; return; }
    const box = element.getBoundingClientRect();
    Object.assign(mark.style, { display: "block", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const { names } = made(element);
    mark.firstChild.textContent = `${names[0] ? `${names[0]} · ` : ""}${element.localName} ${Math.round(box.width)}×${Math.round(box.height)}`;
    mark.firstChild.style.top = box.top > 26 ? "-24px" : "2px";
  };
  const find = (event) => {
    const element = document.elementsFromPoint(event.clientX, event.clientY).find((one) => one !== mark && !mark.contains(one));
    return element && element !== document.documentElement ? element : null;
  };
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const moved = (event) => show(find(event));
  const picked = (event) => {
    stop(event);
    const element = find(event);
    if (!element) return;
    show(element);
    tell("picked", { what: described(element) });
  };
  const pressed = (event) => {
    if (event.key === "Escape") { stop(event); point(false); tell("stopped", {}); }
    // The box around the one that is marked.
    if (event.key === "ArrowUp" && under && under.parentElement !== document.documentElement) { stop(event); show(under.parentElement); }
    if (event.key === "Enter" && under) { stop(event); tell("picked", { what: described(under) }); }
  };
  const again = () => under && show(under.isConnected ? under : null);
  // The box to write in takes room, and what was picked should stay in sight.
  const smaller = () => { if (under && under.isConnected) { under.scrollIntoView({ block: "nearest" }); again(); } };
  const listen = [["pointermove", moved], ["click", picked], ["pointerdown", stop], ["mousedown", stop], ["pointerup", stop], ["mouseup", stop], ["keydown", pressed]];
  function point(on) {
    if (on === !!mark) return;
    for (const [name, work] of listen) (on ? addEventListener : removeEventListener)(name, work, true);
    (on ? addEventListener : removeEventListener)("scroll", again, true);
    (on ? addEventListener : removeEventListener)("resize", smaller);
    if (!on) { mark.remove(); mark = under = null; return; }
    mark = document.createElement("div");
    mark.style.cssText = "all:initial;display:none;position:fixed;z-index:2147483647;pointer-events:none;outline:2px solid #3b82f6;background:rgba(59,130,246,.15);border-radius:2px";
    const name = document.createElement("div");
    name.style.cssText = "all:initial;position:absolute;left:0;white-space:nowrap;font:12px/20px system-ui;color:#fff;background:#2563eb;padding:0 6px;border-radius:3px";
    mark.append(name);
    document.documentElement.append(mark);
  }

  addEventListener("message", (event) => {
    if (event.source !== window.parent || !event.data || typeof event.data.atelier !== "string") return;
    if (!pane) {
      pane = event.origin;
      for (const said of waiting.splice(0)) window.parent.postMessage(said, pane);
      place();
    }
    if (event.data.atelier === "point") point(!!event.data.on);
  });
})();
