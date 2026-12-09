import type { ExpectedMigration } from '../../../../infrastructure/persistence/migration-state.js';

// Exact export-compatible ledger for the Support AI rollout from J0. These
// identities are read-only; drizzle and archive restore never consume them.
const SUPPORT_AI_EXPORT_LEDGER = [
  {
    tag: '0369_support_ai_job_timing',
    when: 1796733099355,
    hash: '2f3b78576357ad822005e2f1b9f2636aa694051c8f3e93d15ad43dc99cc252e4',
  },
  {
    tag: '0370_ticket_reply_intent_shadow',
    when: 1796750593720,
    hash: 'b16eab466442e59c59aa956150d2fa13c76528ae16e26441eec3f67eec5e37e4',
  },
  {
    tag: '0371_support_ai_provider_usage',
    when: 1796750992297,
    hash: 'd1f967606755a3e039d9c4587877be1db54dd1b117a979c2931577c16c6b860e',
  },
  {
    tag: '0372_support_ai_model_prices',
    when: 1796751703662,
    hash: 'ce4c7b628690b88fcee462313230d865f0ce44047f1381ae213a60e44ace5ee4',
  },
  {
    tag: '0373_support_price_rollback_policy',
    when: 1796768659050,
    hash: 'ba3aa5a0464e97ea2cf06a7d457b1a54c5e2be70b7b7d705669ec397e94b6151',
  },
  {
    tag: '0374_support_ai_capacity_slots',
    when: 1796768957299,
    hash: 'c921fb9c112dba36cad44d4cc69b617eec8a6433d51e7168324e97c2516f37a8',
  },
  {
    tag: '0375_support_slots_rollback_policy',
    when: 1796769075108,
    hash: '7c3a4d977c5c82ed56fd02897d4aca7336d5fd795d3b27d9848ab198225cb92d',
  },
  {
    tag: '0376_support_ai_budget_reservations',
    when: 1796778873401,
    hash: '4d777dce6da952db420729bbfb0485775971a0aa3a2ca189841b0523b00f031e',
  },
  {
    tag: '0377_support_ai_budget_reconciliation',
    when: 1796779703701,
    hash: 'b8840b1cb05f6d5fed31c77f14ec04eae6a0f5fdc7b9f3f395b7a51a31dd619c',
  },
  {
    tag: '0378_support_troubleshooting_episodes',
    when: 1796780431008,
    hash: '0327a05838a8ef89b1dc5101f3d26c487200c2fd53047c8bcb9fc1167422508f',
  },
  {
    tag: '0379_support_troubleshooting_rls',
    when: 1796781214924,
    hash: '2f72cf0520f04508914fe528a57cdde1f1efcabf0dfe062c706285f884ec05e7',
  },
  {
    tag: '0380_support_ai_image_notes',
    when: 1796782832191,
    hash: '29f9b04473e4130df647a2b02772f2cefb1884047b8866bc7f0f6c99ef0477cd',
  },
  {
    tag: '0381_support_ai_image_note_retention',
    when: 1796782926916,
    hash: '7ca36deeb6adfb026fe559786aae583fb47c6cf593472338b8aedd5b72490076',
  },
  {
    tag: '0382_support_knowledge_generations',
    when: 1796785807467,
    hash: 'f1fec236171d2173c4f5f9d1e0943e8cc6f019667e68c4a171541e72f1ad32ed',
  },
  {
    tag: '0383_support_knowledge_generation_backstops',
    when: 1796785822876,
    hash: '2ee14b034ff7db109da5c488dbe7d80db5235bb9f24c35d4c36f840801f544c4',
  },
  {
    tag: '0384_support_ai_budget_reservations_system_only',
    when: 1796786514671,
    hash: '23a5eeff4be63f4f6b86dbd076764eef9bdf48f55d5eb20e57d7105ee371b743',
  },
  {
    tag: '0385_defer_support_knowledge_generations',
    when: 1796786544157,
    hash: '6441567f669b3b2269b96be664afa57b541f079dabc7446f33b575af3fb879ef',
  },
] as const satisfies readonly ExpectedMigration[];

export function archiveExportMigrations(
  journal: readonly ExpectedMigration[],
): readonly ExpectedMigration[] {
  const head = journal.at(-1);
  const pin = SUPPORT_AI_EXPORT_LEDGER.findIndex(
    (entry) => entry.tag === head?.tag && entry.when === head.when && entry.hash === head.hash,
  );
  return pin < 0 ? journal : [...journal, ...SUPPORT_AI_EXPORT_LEDGER.slice(pin + 1)];
}
