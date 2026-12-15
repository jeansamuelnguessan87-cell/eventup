import { Link } from "react-router";
import { Empty, Page } from "../components/ui";

export default function NotFound() {
  return (
    <Page>
      <Empty title="Page introuvable" action={<Link to="/" className="font-bold text-accent">Retour à l'accueil</Link>} />
    </Page>
  );
}
