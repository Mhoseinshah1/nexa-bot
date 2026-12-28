import { useId, useState } from 'react';
import { Icon } from '../ui/icons';

/** Keep the text readable for viewers who cannot open the editor. */
export function SupportExcerpt({ title, body }: { title: string; body: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="r3-excerpt">
      <button
        type="button"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name="chevron" size={15} />
        <bdi>{title}</bdi>
      </button>
      <span className="support-answer" dir="auto" id={id}>
        {body}
      </span>
    </div>
  );
}
