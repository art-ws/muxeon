import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SetupPage } from "./SetupPage";
import { type Lang, type Messages, loadLang, parseMessages, saveLang, translator } from "./i18n";
import { I18nContext } from "./i18n-context";

/** The panel starts in English; here nobody has chosen yet, so the browser's own counts. */
function firstLang(): Lang {
  const chosen = loadLang();
  return chosen === "en" && navigator.language.startsWith("ru") ? "ru" : chosen;
}

function Setup(): React.JSX.Element {
  const [lang, setLang] = useState(firstLang);
  const [messages, setMessages] = useState<Messages | undefined>(undefined);
  useEffect(() => {
    saveLang(lang);
    setMessages(undefined);
    if (lang === "en") return;
    void fetch(`assets/i18n/${lang}.json`)
      .then(async (reply) => setMessages(parseMessages(await reply.json())))
      .catch(() => undefined);
  }, [lang]);
  return (
    <I18nContext.Provider value={translator(messages)}>
      <SetupPage lang={lang} onLang={setLang} />
    </I18nContext.Provider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
createRoot(root).render(<Setup />);
