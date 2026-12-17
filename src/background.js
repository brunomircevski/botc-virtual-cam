// Clicking the toolbar icon opens the extension settings in a full tab
// (a native file picker inside an action popup closes the popup on some OSes).
const ext = globalThis.browser ?? globalThis.chrome;

ext.action.onClicked.addListener(() => {
  ext.runtime.openOptionsPage();
});
