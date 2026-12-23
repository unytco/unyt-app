import "./bundle-ran";
import "./utils/console-to-log";
import "./theme";
import { html, render } from "lit";
import { launchValuesHold } from "./services/launch-values";

const splashTemplate = html`
  <runtime-boot-view viewMode="splash" .inSplashWindow=${true}></runtime-boot-view>
`;

const container = document.getElementById("app");
// The boot view's imports reach every reader of the launch values, so it loads once they hold.
if (container && launchValuesHold()) {
  void import("./components/runtime/runtime-boot-view.js").then(() =>
    render(splashTemplate, container)
  );
}
