import { isL3codeConnectState, L3CODE_CONNECT_STATE_HEADER } from "@t3tools/shared/appLinks";
import {
  escapePersonalConnectHtml,
  PERSONAL_CONNECT_PAIR_PATH,
  personalConnectAppPage,
  personalConnectPage,
  personalConnectPageHeaders,
} from "@t3tools/shared/personalConnect";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as PersonalConnect from "./PersonalConnect.ts";

const page = (title: string, content = "", status = 200) =>
  HttpServerResponse.text(personalConnectPage(title, content), {
    status,
    headers: personalConnectPageHeaders,
    contentType: "text/html; charset=utf-8",
  });

function appPage() {
  const response = personalConnectAppPage(
    "正在连接电脑…",
    `const bridge = window.ReactNativeWebView || window.l3codeDesktopBridge;
if (bridge) {
  const state = new URL(location.href).searchParams.get("state");
  fetch(location.pathname, {
    method: "POST",
    redirect: "error",
    headers: { "${L3CODE_CONNECT_STATE_HEADER}": state },
  }).then(response => {
    if (!response.ok) throw new Error();
    return response.json();
  }).then(result => bridge.postMessage(JSON.stringify(result)))
    .catch(() => bridge.postMessage(JSON.stringify({ state, error: true })));
}`,
  );
  return HttpServerResponse.fromWeb(response);
}

const handle = Effect.fnUntraced(function* (
  connect: PersonalConnect.PersonalConnect["Service"],
  issue: boolean,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const appState = issue
    ? request.headers[L3CODE_CONNECT_STATE_HEADER]
    : URL.parse(request.url, "https://localhost")?.searchParams.get("state");
  if (appState != null && !isL3codeConnectState(appState)) {
    return HttpServerResponse.empty({ status: 400, headers: personalConnectPageHeaders });
  }
  const result = yield* connect.pair({
    assertion: request.headers["cf-access-jwt-assertion"],
    requestOrigin: request.headers.origin,
    issue,
  });

  switch (result.status) {
    case "disabled":
      return HttpServerResponse.empty({ status: 404, headers: personalConnectPageHeaders });
    case "denied":
      return HttpServerResponse.empty({ status: 403, headers: personalConnectPageHeaders });
    case "unavailable":
      return page("配对暂不可用", "", 503);
    case "confirm":
      if (appState) return appPage();
      return page(
        "连接这台电脑",
        '<p>为当前设备生成一次性配对链接。</p><form method="post"><button>生成配对链接</button></form>',
      );
    case "issued": {
      const url = result.url.href;
      if (appState) {
        return HttpServerResponse.jsonUnsafe(
          { state: appState, pairingUrl: url },
          {
            headers: personalConnectPageHeaders,
          },
        );
      }
      const escaped = escapePersonalConnectHtml(url);
      const desktop = escapePersonalConnectHtml(buildPairingAppLink(url));
      return page(
        "配对这台设备",
        `<p><a href="${escaped}">在浏览器连接</a> · <a href="${desktop}">在桌面端连接</a></p>
<label>手机端可以复制以下链接，到 L3code 的「添加环境」中粘贴。<input readonly value="${escaped}"></label>
<p>链接在 5 分钟后过期，仅可使用一次。</p>`,
      );
    }
  }
});

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const connect = yield* PersonalConnect.PersonalConnect;
    return Layer.mergeAll(
      HttpRouter.add("GET", PERSONAL_CONNECT_PAIR_PATH, handle(connect, false)),
      HttpRouter.add("POST", PERSONAL_CONNECT_PAIR_PATH, handle(connect, true)),
    );
  }),
).pipe(Layer.provide(PersonalConnect.layer));
