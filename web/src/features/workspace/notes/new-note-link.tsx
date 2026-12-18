import { Link, useNavigate, type LinkProps } from "react-router-dom";
import { markNotesNewIntent } from "./notes-new-intent";

export function NewNoteLink({ onClick, ...props }: Omit<LinkProps, "to">) {
  const navigate = useNavigate();
  const to = "/workspace/notes?new=1";
  return (
    <Link
      {...props}
      to={to}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        navigate(to, { state: markNotesNewIntent() });
      }}
    />
  );
}
