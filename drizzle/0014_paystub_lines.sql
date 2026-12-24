ALTER TABLE "paystubs" ADD COLUMN "medical_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_medical_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "dental_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_dental_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "vision_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_vision_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "after_tax_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_after_tax_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "imputed_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_imputed_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "employer_hsa_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_employer_hsa_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "untaxed_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "ytd_untaxed_cents" bigint;--> statement-breakpoint
ALTER TABLE "paystubs" ADD COLUMN "deposit_split" jsonb;