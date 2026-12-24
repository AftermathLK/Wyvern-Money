import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CATEGORY_NAME_MAX,
  categoryNameProblem,
  cleanCategoryName,
  defaultBudgetMode,
  defaultCategoryColor,
  GROUP_KIND_LABEL,
} from "@/lib/finance/category-edit";

describe("category names", () => {
  test("whitespace is trimmed and collapsed", () => {
    assert.equal(cleanCategoryName("  Kids   activities \t"), "Kids activities");
  });

  test("empty, too long and duplicate names are refused", () => {
    assert.equal(categoryNameProblem("   ", []), "Enter a name.");
    assert.equal(categoryNameProblem("x".repeat(CATEGORY_NAME_MAX + 1), []), `Keep the name under ${CATEGORY_NAME_MAX} characters.`);
    assert.equal(categoryNameProblem("x".repeat(CATEGORY_NAME_MAX), []), null);
    assert.equal(categoryNameProblem("groceries ", ["Groceries", "Dining Out"]), "There's already a category called groceries in this group.");
    assert.equal(categoryNameProblem("Pet  food", ["pet food"]), "There's already a category called Pet food in this group.");
    assert.equal(categoryNameProblem("Kids", ["Groceries"]), null);
    assert.equal(categoryNameProblem("Bills", ["bills"], "group"), "There's already a group called Bills.");
  });
});

describe("defaults for new categories", () => {
  test("colour follows the group kind; personal ones are rose", () => {
    assert.equal(defaultCategoryColor("income", "family"), "emerald");
    assert.equal(defaultCategoryColor("fixed", "family"), "sky");
    assert.equal(defaultCategoryColor("variable", "family"), "amber");
    assert.equal(defaultCategoryColor("savings", "family"), "violet");
    assert.equal(defaultCategoryColor("savings", "personal"), "rose");
  });

  test("savings roll over, the rest reset monthly", () => {
    assert.equal(defaultBudgetMode("savings"), "rollover_envelope");
    assert.equal(defaultBudgetMode("variable"), "monthly_reset");
    assert.equal(GROUP_KIND_LABEL.fixed, "Fixed bills");
  });
});
