export type InputHistory = {
  entries: readonly string[];
  index: number;
  draft: string;
  input: string;
};

export const emptyInputHistory: InputHistory = { entries: [], index: -1, draft: "", input: "" };

type InputAction =
  | { type: "previous" | "next" }
  | { type: "edit" | "submit"; input: string };

export function updateInputHistory(state: InputHistory, action: InputAction): InputHistory {
  switch (action.type) {
    case "edit":
      return { ...state, index: -1, draft: "", input: action.input };
    case "submit":
      return {
        ...emptyInputHistory,
        entries: state.entries.at(-1) === action.input ? state.entries : [...state.entries, action.input],
      };
    case "previous": {
      if (!state.entries.length || state.index === 0) return state;
      const index = state.index === -1 ? state.entries.length - 1 : state.index - 1;
      return { ...state, index, input: state.entries[index], draft: state.index === -1 ? state.input : state.draft };
    }
    case "next": {
      if (state.index === -1) return state;
      const index = state.index + 1;
      return index === state.entries.length
        ? { ...state, index: -1, input: state.draft, draft: "" }
        : { ...state, index, input: state.entries[index] };
    }
  }
}
