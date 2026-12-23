import { useMutation } from '@tanstack/react-query';
import type { GiftCardBatchWire } from '@nexa/contracts';
import { fetchGiftCardExport, giftCardExportUrl } from '../api/client';
import { t } from '../i18n/web.fa';
import { ErrorRef } from '../ui/kit';
import { Icon } from '../ui/icons';
import { buildXlsx, parseCsv, XLSX_TYPE } from '../ui/xlsx';
import { messageFor } from './settings';

/**
 * A batch's real codes, while the server still offers them. CSV is the server's own download.
 * Excel is THE SAME export asked for once more and rewritten as a workbook here, so both files
 * hold the same codes, both are authorised by `gift_cards.export`, and both are audited.
 */
export function GiftCardDownloads({ batch }: { batch: GiftCardBatchWire }) {
  const excel = useMutation({
    mutationFn: async () => {
      const rows = parseCsv(await fetchGiftCardExport(batch.id));
      return new Blob([buildXlsx(t('web.gift_cards_title'), rows)], { type: XLSX_TYPE });
    },
    onSuccess: (file) => {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = `gift-cards-${batch.id.replaceAll('-', '').slice(0, 8)}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  });
  if (batch.exportAvailableUntil === null) return null;
  return (
    <span className="gr-downloads" role="group" aria-label={t('web.gift_cards_download_group')}>
      <a
        className="btn sm"
        href={giftCardExportUrl(batch.id)}
        download
        title={t('web.gift_cards_download')}
        aria-label={t('web.gift_cards_download')}
      >
        <Icon name="download" size={14} />
        CSV
      </a>
      <button
        type="button"
        className="btn sm"
        title={t('web.gift_cards_download_excel')}
        aria-label={t('web.gift_cards_download_excel')}
        disabled={excel.isPending}
        onClick={() => excel.mutate()}
      >
        <Icon name="download" size={14} />
        Excel
      </button>
      {excel.isError && (
        <span className="danger small" role="alert">
          {messageFor(excel.error)} <ErrorRef error={excel.error} />
        </span>
      )}
    </span>
  );
}
