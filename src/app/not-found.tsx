import { Container } from "@/ui/components";
import { Button } from "@/components/interactive";
import { s, space } from "@/ui/theme";

export default function NotFound() {
  return (
    <Container narrow style={{ paddingTop: space.xxl, paddingBottom: space.xxl }}>
      <div style={s.stack(space.md)}>
        <h1 style={s.h2}>Not found</h1>
        <p style={s.body}>That page or device doesn&apos;t exist. It may have been deleted.</p>
        <div>
          <Button href="/devices">Go to devices</Button>
        </div>
      </div>
    </Container>
  );
}
