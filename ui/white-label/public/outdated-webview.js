// ES5 only, so that the WebViews too old for the bundle run it too.
(function () {
  var update = window.UnytWebViewUpdate;
  if (!update) return;

  document.addEventListener("DOMContentLoaded", function () {
    if (!window.__unytBundleRan || !hasWhatTheBundleUses(window)) show();
  });

  // The APIs the bundle calls and the CSS its layout depends on, which a WebView that parses it can still lack.
  function hasWhatTheBundleUses(w) {
    return (
      typeof w.structuredClone === "function" &&
      typeof w.AbortSignal.timeout === "function" &&
      typeof w.String.prototype.replaceAll === "function" &&
      typeof w.Element.prototype.getAnimations === "function" &&
      typeof w.Element.prototype.replaceChildren === "function" &&
      "finished" in w.Animation.prototype &&
      w.CSS.supports("selector(:has(*))") &&
      w.CSS.supports("(container-type: inline-size)") &&
      w.CSS.supports("(translate: 0)") &&
      w.CSS.supports("(rotate: 0deg)") &&
      w.CSS.supports("(scale: 1)")
    );
  }

  function show() {
    var style = document.createElement("style");
    style.textContent =
      ".outdated-webview { position: fixed; top: 0; right: 0; bottom: 0; left: 0; z-index: 2147483647;" +
      " display: flex; flex-direction: column; align-items: center; justify-content: center;" +
      " padding: 24px; background-color: #4f4f5e; color: #d1d1d4; text-align: center;" +
      " font-family: -apple-system, BlinkMacSystemFont, Inter, system-ui, Roboto, sans-serif; }" +
      ".outdated-webview p { max-width: 450px; margin: 0 0 24px; font-size: 16px; line-height: 1.5; }" +
      ".outdated-webview button { height: 40px; padding: 0 20px; border: 1px solid #084fa2;" +
      " border-radius: 8px; background-color: #084fa2; color: #ffffff; font-family: inherit;" +
      " font-size: 14px; font-weight: 600; }" +
      ".outdated-webview button:active { background-color: #2069be; border-color: #2069be; }";
    document.head.appendChild(style);

    var page = document.createElement("div");
    page.className = "outdated-webview";
    page.setAttribute("data-testid", "unyt-outdated-webview");
    var message = document.createElement("p");
    message.textContent =
      "This phone's " +
      update.label() +
      " is too old. Update it from Google Play, then open " +
      update.app() +
      " again.";
    var button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-testid", "unyt-outdated-webview-update");
    button.textContent = "Open Google Play";
    button.addEventListener("click", function () {
      button.blur();
      update.open();
    });
    page.appendChild(message);
    page.appendChild(button);
    document.body.appendChild(page);

    var bars = window.UnytSystemBars;
    if (!bars) return;
    var fit = function () {
      var insets = JSON.parse(bars.insets());
      page.style.paddingTop = insets.top + 24 + "px";
      page.style.paddingBottom = insets.bottom + 24 + "px";
    };
    fit();
    window.addEventListener("unyt-system-bars", fit);
  }
})();
