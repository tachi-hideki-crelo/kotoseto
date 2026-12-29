const LINKS = [
  ["/terms", "利用規約"],
  ["/privacy", "プライバシーポリシー"],
  ["/legal/commerce", "特定商取引法に基づく表記"],
] as const;

/** newTab: for a screen that must not be left, such as an open purchase. */
export default function LegalLinks({ newTab = false }: { newTab?: boolean }) {
  return (
    <nav className="legal-links" aria-label="規約とポリシー">
      {LINKS.map(([href, text]) => (
        <a
          key={href}
          href={href}
          {...(newTab && { target: "_blank", rel: "noreferrer" })}
        >
          {text}
        </a>
      ))}
      {!newTab && <a href="/support">サポート</a>}
    </nav>
  );
}
