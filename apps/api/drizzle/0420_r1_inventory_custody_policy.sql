CREATE POLICY "nexa_dp_custody_update" ON "dp_allocations" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_allocations" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_insert" ON "dp_allocations" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_update" ON "dp_inventory_deliveries" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_inventory_deliveries" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_insert" ON "dp_inventory_deliveries" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_update" ON "dp_inventory_items" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_inventory_items" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_insert" ON "dp_inventory_items" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path())
      OR (state = 'AVAILABLE' AND hold_version = 0 AND reserved_until IS NULL AND reserved_order_line_id IS NULL));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_update" ON "dp_order_lines" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_order_lines" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_insert" ON "dp_order_lines" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_update" ON "dp_reveal_audits" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_reveal_audits" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));