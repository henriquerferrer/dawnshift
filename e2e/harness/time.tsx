import { hydrateRoot } from "react-dom/client";
import "../../src/app/theme.css";
import { Time } from "../../src/app/components/Time.tsx";

const at = Number(new URLSearchParams(location.search).get("at"));
hydrateRoot(document.getElementById("root") as HTMLElement, <Time at={at} />);
