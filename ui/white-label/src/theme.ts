import "@shoelace-style/shoelace/dist/themes/light.css";
import "./styles/fonts.css";
import "./styles/safe-area.css";
import { setBasePath } from "@shoelace-style/shoelace/dist/utilities/base-path.js";
import { registerIconLibrary } from "@shoelace-style/shoelace";

setBasePath("/node_modules/@shoelace-style/shoelace/dist/");

registerIconLibrary("material", {
  resolver: name => `assets/icons/material/outlined/${name}.svg`,
  mutator: svg => svg.setAttribute("fill", "currentColor"),
});
registerIconLibrary("unyt", {
  resolver: name => `assets/icons/unyt/${name}.svg`,
  mutator: svg => svg.setAttribute("fill", "currentColor"),
});
