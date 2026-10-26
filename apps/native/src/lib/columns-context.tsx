import Storage from "expo-sqlite/kv-store";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useMemo,
  useRef,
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
  parseViewColumns,
  VIEW_COLUMNS_KEY,
  type ViewColumns,
  viewColumnCount,
  withViewColumns,
} from "./columns";

interface ColumnLayout {
  wide: boolean;
  columns: ColumnPreference;
  preference: ColumnPreference;
  setPreference: (value: ColumnPreference) => void;
  // Overrides per view id; null clears one so the view follows the preference.
  viewColumns: ViewColumns;
  columnsForView: (viewId: string) => ColumnPreference;
  setViewColumns: (viewId: string, value: ColumnPreference | null) => void;
}
const ColumnContext = createContext<ColumnLayout>({
  wide: false,
  columns: 1,
  preference: DEFAULT_COLUMN_PREFERENCE,
  setPreference: () => {},
  viewColumns: {},
  columnsForView: () => 1,
  setViewColumns: () => {},
});

function readPreference() {
  try {
    return parseColumnPreference(Storage.getItemSync(COLUMN_PREFERENCE_KEY));
  } catch {
    return DEFAULT_COLUMN_PREFERENCE;
  }
}

function readViewColumns() {
  try {
    return parseViewColumns(Storage.getItemSync(VIEW_COLUMNS_KEY));
  } catch {
    return {};
  }
}

// Kept on this device only: whether a screen is wide depends on the phone.
export function ColumnProvider({ children }: PropsWithChildren) {
  const { width } = useWindowDimensions();
  const [preference, setState] = useState(readPreference);
  const [viewColumns, setViewState] = useState(readViewColumns);
  // Successive changes before a re-render must build on each other.
  const latestViewColumns = useRef(viewColumns);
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
      viewColumns,
      columnsForView: (viewId) =>
        viewColumnCount(width, preference, viewColumns, viewId),
      setViewColumns: (viewId, next) => {
        const updated = withViewColumns(
          latestViewColumns.current,
          viewId,
          next,
        );
        latestViewColumns.current = updated;
        setViewState(updated);
        void Storage.setItem(VIEW_COLUMNS_KEY, JSON.stringify(updated)).catch(
          () => {},
        );
      },
    }),
    [width, preference, viewColumns],
  );
  return <ColumnContext value={value}>{children}</ColumnContext>;
}
export function useColumns() {
  return useContext(ColumnContext);
}
