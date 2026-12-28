import { useState } from 'react';
import { t } from '../i18n/t.js';
import {
  APPEARANCE_ACCENTS,
  APPEARANCE_MODES,
  readAppearance,
  resetAppearance,
  setAppearance,
  type Appearance,
} from '../telegram.js';
import { Button, Card } from '../ui.js';

export function AppearanceSettings() {
  const [selected, setSelected] = useState(readAppearance);

  function choose(next: Appearance) {
    setAppearance(next);
    setSelected(next);
  }

  return (
    <Card>
      <h2>{t('miniapp.appearance_title')}</h2>
      <fieldset className="appearance-options">
        <legend>{t('miniapp.appearance_mode')}</legend>
        {APPEARANCE_MODES.map((mode) => (
          <label key={mode}>
            <input
              type="radio"
              name="appearance-mode"
              checked={selected.mode === mode}
              onChange={() => choose({ ...selected, mode })}
            />
            {t(`miniapp.appearance_${mode}`)}
          </label>
        ))}
      </fieldset>
      <fieldset className="appearance-options">
        <legend>{t('miniapp.appearance_accent')}</legend>
        {APPEARANCE_ACCENTS.map((accent) => (
          <label key={accent}>
            <input
              type="radio"
              name="appearance-accent"
              checked={selected.accent === accent}
              onChange={() => choose({ ...selected, accent })}
            />
            <span className="appearance-swatch" data-accent={accent} aria-hidden="true" />
            {t(`miniapp.appearance_${accent}`)}
          </label>
        ))}
      </fieldset>
      <Button
        onClick={() => {
          resetAppearance();
          setSelected(readAppearance());
        }}
      >
        {t('miniapp.appearance_reset')}
      </Button>
    </Card>
  );
}
