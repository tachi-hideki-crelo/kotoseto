import Storage from "expo-sqlite/kv-store";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useMemo,
  useState,
} from "react";
import { useWindowDimensions } from "react-native";
import {
  COLUMN_PREFERENCE_KEY,
  type ColumnPreference,
  columnCount,
  DEFAULT_COLUMN_PREFERENCE,
  isWideScreen,
  parseColumnPreference,
} from "./columns";

interface ColumnLayout {
  wide: boolean;
  columns: ColumnPreference;
  preference: ColumnPreference;
  setPreference: (value: ColumnPreference) => void;
}
const ColumnContext = createContext<ColumnLayout>({
  wide: false,
  columns: 1,
  preference: DEFAULT_COLUMN_PREFERENCE,
  setPreference: () => {},
});

function readPreference() {
  try {
    return parseColumnPreference(Storage.getItemSync(COLUMN_PREFERENCE_KEY));
  } catch {
    return DEFAULT_COLUMN_PREFERENCE;
  }
}

// Kept on this device only: whether a screen is wide depends on the phone.
export function ColumnProvider({ children }: PropsWithChildren) {
  const { width } = useWindowDimensions();
  const [preference, setState] = useState(readPreference);
  const value = useMemo<ColumnLayout>(
    () => ({
      wide: isWideScreen(width),
      columns: columnCount(width, preference),
      preference,
      setPreference: (next) => {
        setState(next);
        void Storage.setItem(COLUMN_PREFERENCE_KEY, String(next)).catch(
          () => {},
        );
      },
    }),
    [width, preference],
  );
  return <ColumnContext value={value}>{children}</ColumnContext>;
}
export function useColumns() {
  return useContext(ColumnContext);
}
