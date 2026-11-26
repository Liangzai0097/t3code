import { useRef, useState } from "react";
import { WebView } from "react-native-webview";
import { uuidv4 } from "../../lib/uuid";
import {
  personalConnectLoginUrl,
  personalConnectNavigationAllowed,
  readPersonalConnectMessage,
} from "./personalConnectLogin";

export function PersonalConnectLoginView(props: {
  readonly onPair: (pairingUrl: string) => void;
  readonly onError: (reason: "no-single-host" | "unavailable") => void;
}) {
  const [state] = useState(uuidv4);
  const [hostname, setHostname] = useState<string>();
  const activeUrl = personalConnectLoginUrl(state, hostname);
  const handled = useRef<string | undefined>(undefined);
  const fail = () => props.onError("unavailable");

  return (
    <WebView
      source={{ uri: activeUrl }}
      originWhitelist={["*"]}
      mixedContentMode="never"
      setSupportMultipleWindows={false}
      thirdPartyCookiesEnabled={false}
      webviewDebuggingEnabled={false}
      onShouldStartLoadWithRequest={(request) =>
        personalConnectNavigationAllowed(request.url, activeUrl)
      }
      onError={fail}
      onHttpError={(event) => {
        if (event.nativeEvent.url === activeUrl) fail();
      }}
      onContentProcessDidTerminate={fail}
      onRenderProcessGone={fail}
      onMessage={({ nativeEvent }) => {
        if (handled.current === activeUrl) return;
        const result = readPersonalConnectMessage({ ...nativeEvent, state, hostname });
        if (!result) return;
        handled.current = activeUrl;
        switch (result.type) {
          case "host":
            setHostname(result.hostname);
            break;
          case "pair":
            props.onPair(result.pairingUrl);
            break;
          case "no-single-host":
            props.onError("no-single-host");
            break;
          case "error":
            fail();
            break;
        }
      }}
    />
  );
}
