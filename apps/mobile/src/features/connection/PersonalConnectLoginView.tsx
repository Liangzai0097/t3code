import type { PersonalConnectDeviceEntry } from "@t3tools/shared/personalConnectProtocol";
import { T, useGT, Var } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { uuidv4 } from "../../lib/uuid";
import {
  personalConnectLoginUrl,
  personalConnectNavigationAllowed,
  readPersonalConnectMessage,
} from "./personalConnectLogin";

export function PersonalConnectLoginView(props: {
  readonly existingHostnames?: ReadonlySet<string>;
  readonly onPair: (pairingUrl: string) => void;
  readonly onPairBatch?: (pairingUrls: ReadonlyArray<string>) => void;
  readonly onError: (reason: "no-single-host" | "unavailable") => void;
}) {
  const gt = useGT();
  const [state] = useState(uuidv4);
  const [hostname, setHostname] = useState<string>();
  const [discoveredDevices, setDiscoveredDevices] =
    useState<ReadonlyArray<PersonalConnectDeviceEntry> | null>(null);
  const [queue, setQueue] = useState<ReadonlyArray<PersonalConnectDeviceEntry>>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const collectedUrls = useRef<string[]>([]);
  const activeUrl = personalConnectLoginUrl(state, hostname);
  const handled = useRef<string | undefined>(undefined);
  const fail = () => props.onError("unavailable");

  const startPairingQueue = (targets: ReadonlyArray<PersonalConnectDeviceEntry>) => {
    if (targets.length === 0) return;
    collectedUrls.current = [];
    handled.current = undefined;
    setQueue(targets);
    setQueueIndex(0);
    setHostname(targets[0]!.hostname);
  };

  const pendingDevices = (discoveredDevices ?? []).filter(
    (device) => !props.existingHostnames?.has(device.hostname.toLowerCase()),
  );
  const isBatchPairing = queue.length > 0 && hostname !== undefined;

  return (
    <View className="flex-1">
      <View className={discoveredDevices && !isBatchPairing ? "h-0 overflow-hidden" : "flex-1"}>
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
                setQueue([{ hostname: result.hostname, label: result.hostname }]);
                setQueueIndex(0);
                setHostname(result.hostname);
                break;
              case "hosts":
                setDiscoveredDevices(result.devices);
                break;
              case "pair": {
                if (queue.length <= 1) {
                  props.onPair(result.pairingUrl);
                  break;
                }
                const nextUrls = [...collectedUrls.current, result.pairingUrl];
                collectedUrls.current = nextUrls;
                const nextIndex = queueIndex + 1;
                if (nextIndex < queue.length) {
                  setQueueIndex(nextIndex);
                  setHostname(queue[nextIndex]!.hostname);
                } else if (props.onPairBatch) {
                  props.onPairBatch(nextUrls);
                } else {
                  props.onPair(nextUrls[0]!);
                }
                break;
              }
              case "no-single-host":
                props.onError("no-single-host");
                break;
              case "error":
                if (queue.length > 1) {
                  const nextIndex = queueIndex + 1;
                  if (nextIndex < queue.length) {
                    setQueueIndex(nextIndex);
                    setHostname(queue[nextIndex]!.hostname);
                    break;
                  }
                  if (collectedUrls.current.length > 0) {
                    if (props.onPairBatch) {
                      props.onPairBatch(collectedUrls.current);
                    } else {
                      props.onPair(collectedUrls.current[0]!);
                    }
                    break;
                  }
                }
                fail();
                break;
            }
          }}
        />
      </View>

      {discoveredDevices && !isBatchPairing ? (
        <ScrollView contentContainerClassName="px-4 py-5 gap-4">
          <View className="gap-1">
            <Text className="text-[17px] font-semibold text-foreground">
              <T>Select computers to connect</T>
            </Text>
            <Text className="text-[13px] text-foreground-muted">
              <T>
                Found <Var>{discoveredDevices.length}</Var> registered computers under your account.
                Tap one to connect, or connect them all at once.
              </T>
            </Text>
          </View>

          <Button
            tone="primary"
            fullWidth
            label={
              pendingDevices.length > 0 && pendingDevices.length < discoveredDevices.length
                ? gt("Connect {count} new computers", { count: pendingDevices.length })
                : gt("Connect all {count} computers", { count: discoveredDevices.length })
            }
            onPress={() =>
              startPairingQueue(pendingDevices.length > 0 ? pendingDevices : discoveredDevices)
            }
          />

          <ListSection>
            {discoveredDevices.map((device) => {
              const alreadyConnected = Boolean(
                props.existingHostnames?.has(device.hostname.toLowerCase()),
              );
              return (
                <ListRow
                  key={device.hostname}
                  label={device.label}
                  description={device.hostname}
                  detail={alreadyConnected ? gt("Connected") : gt("Connect")}
                  selected={alreadyConnected}
                  onPress={() => startPairingQueue([device])}
                />
              );
            })}
          </ListSection>
        </ScrollView>
      ) : null}
    </View>
  );
}
