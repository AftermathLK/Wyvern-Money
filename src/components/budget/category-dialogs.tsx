"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  createCategoryAction,
  createCategoryGroupAction,
  listCategoryGroupsAction,
  updateCategoryAction,
  updateCategoryGroupAction,
} from "@/lib/actions/categories";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { CategoryGroupChoice } from "@/lib/data/categories";
import type { CategoryGroupKind } from "@/lib/db/schema";
import { CATEGORY_NAME_MAX, categoryNameProblem, GROUP_KIND_LABEL, GROUP_KINDS } from "@/lib/finance/category-edit";

/** The group a new category lands in when none was chosen: the first family "variable spending" group. */
function defaultGroup(groups: CategoryGroupChoice[]): string {
  return (groups.find((g) => g.scope === "family" && g.kind === "variable") ?? groups[0])?.id ?? "";
}

export interface CategoryDialogTarget {
  mode: "create" | "edit";
  /** Edit: the category. */
  id?: string;
  name?: string;
  groupId?: string;
  scope?: "family" | "personal";
}

/**
 * Add or edit a category. `groups` may be omitted (a category picker anywhere in the app): they're
 * fetched when the dialog opens. `onCreated` receives the new category's id.
 */
export function CategoryDialog({
  target,
  groups: given,
  siblingNames,
  onOpenChange,
  onCreated,
}: {
  target: CategoryDialogTarget;
  groups?: CategoryGroupChoice[];
  /** Names already in each group (for the duplicate hint); the server checks anyway. */
  siblingNames?: Record<string, string[]>;
  onOpenChange: (open: boolean) => void;
  onCreated?: (category: { id: string; name: string }) => void;
}) {
  const [groups, setGroups] = useState<CategoryGroupChoice[] | null>(given ?? null);
  const [name, setName] = useState(target.name ?? "");
  const [groupId, setGroupId] = useState(target.groupId ?? (given ? defaultGroup(given) : ""));
  const [pending, startTransition] = useTransition();
  const editing = target.mode === "edit";

  useEffect(() => {
    if (given) return;
    let live = true;
    void callAction(() => listCategoryGroupsAction(), NO_ANSWER_READ).then((res) => {
      if (!live) return;
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setGroups(res.data);
      setGroupId((g) => g || defaultGroup(res.data));
    });
    return () => {
      live = false;
    };
  }, [given]);

  // A category keeps its kind of ownership: family ones move between family groups, personal ones between yours.
  const choices = (groups ?? []).filter((g) => !editing || g.scope === target.scope);
  const family = choices.filter((g) => g.scope === "family");
  const personal = choices.filter((g) => g.scope === "personal");
  const group = choices.find((g) => g.id === groupId);
  const siblings = (siblingNames?.[groupId] ?? []).filter((n) => !editing || n !== target.name || groupId !== target.groupId);
  const problem = name.trim() ? categoryNameProblem(name, siblings) : null;
  const valid = !!group && !!name.trim() && !problem;

  function submit() {
    startTransition(async () => {
      const id = editing ? target.id : undefined;
      if (id) {
        const res = await callAction(() => updateCategoryAction({ id, name, groupId }));
        if (!res.ok) return void toast.error(res.error);
        toast.success("Saved.");
      } else {
        const res = await callAction(() => createCategoryAction({ name, groupId }));
        if (!res.ok) return void toast.error(res.error);
        toast.success(`Added ${res.data.name} to ${res.data.groupName}.`);
        onCreated?.({ id: res.data.id, name: res.data.name });
      }
      onOpenChange(false);
    });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            // Opened from inside another form, whose own submit React would run too.
            e.stopPropagation();
            if (valid && !pending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{editing ? "Edit category" : "New category"}</DialogTitle>
            <DialogDescription>
              {editing
                ? "Renaming changes it everywhere it's used."
                : "Family groups are shared with the household; your personal groups are only yours."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="category-name">Name</Label>
              <Input
                id="category-name"
                value={name}
                maxLength={CATEGORY_NAME_MAX + 20}
                autoComplete="off"
                autoFocus
                placeholder="e.g. Kids' activities"
                onChange={(e) => setName(e.target.value)}
                aria-invalid={!!problem}
              />
              {problem && <p className="text-xs text-destructive">{problem}</p>}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="category-group">Group</Label>
              <Select value={groupId} onValueChange={setGroupId} disabled={!groups}>
                <SelectTrigger id="category-group" className="w-full">
                  <SelectValue placeholder={groups ? "Choose a group" : "Loading…"} />
                </SelectTrigger>
                <SelectContent>
                  {family.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Family</SelectLabel>
                      {family.map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {personal.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Only you</SelectLabel>
                      {personal.map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
              {group && (
                <p className="text-xs text-muted-foreground">
                  {GROUP_KIND_LABEL[group.kind]} · {group.scope === "family" ? "everyone in the household can use it" : "only you can see and use it"}
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || pending}>
              {pending && <Spinner />} {editing ? "Save" : "Add category"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface GroupDialogTarget {
  mode: "create" | "edit";
  id?: string;
  name?: string;
  kind?: CategoryGroupKind;
  scope?: "family" | "personal";
}

/** Add a group (family or personal) or rename one / change its kind. */
export function GroupDialog({
  target,
  existingNames,
  onOpenChange,
}: {
  target: GroupDialogTarget;
  /** Group names by scope, for the duplicate hint. */
  existingNames: Record<"family" | "personal", string[]>;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = target.mode === "edit";
  const [name, setName] = useState(target.name ?? "");
  const [kind, setKind] = useState<CategoryGroupKind>(target.kind ?? "variable");
  const [scope, setScope] = useState<"family" | "personal">(target.scope ?? "family");
  const [pending, startTransition] = useTransition();
  const others = existingNames[scope].filter((n) => !editing || n !== target.name);
  const problem = name.trim() ? categoryNameProblem(name, others, "group") : null;
  const valid = !!name.trim() && !problem;

  function submit() {
    startTransition(async () => {
      const id = editing ? target.id : undefined;
      const res = await callAction(() => (id ? updateCategoryGroupAction({ id, name, kind }) : createCategoryGroupAction({ name, kind, scope })));
      if (!res.ok) return void toast.error(res.error);
      toast.success(editing ? "Saved." : "Group added. Add categories to it next.");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            // Opened from inside another form, whose own submit React would run too.
            e.stopPropagation();
            if (valid && !pending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{editing ? "Edit group" : "New group"}</DialogTitle>
            <DialogDescription>Groups organize categories in the budget, and their kind decides how the budget counts them.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="group-name">Name</Label>
              <Input
                id="group-name"
                value={name}
                maxLength={CATEGORY_NAME_MAX + 20}
                autoComplete="off"
                autoFocus
                placeholder="e.g. Kids"
                onChange={(e) => setName(e.target.value)}
                aria-invalid={!!problem}
              />
              {problem && <p className="text-xs text-destructive">{problem}</p>}
            </div>
            <div className="grid gap-2">
              <Label>Kind</Label>
              <RadioGroup value={kind} onValueChange={(v) => setKind(v as CategoryGroupKind)} className="gap-2">
                {GROUP_KINDS.map((k) => (
                  <Label
                    key={k.kind}
                    htmlFor={`group-kind-${k.kind}`}
                    className="flex cursor-pointer items-start gap-3 rounded-md border border-hairline p-2.5 font-normal has-[[data-state=checked]]:border-primary"
                  >
                    <RadioGroupItem id={`group-kind-${k.kind}`} value={k.kind} className="mt-0.5" />
                    <span className="grid gap-0.5">
                      <span className="text-sm font-medium">{k.label}</span>
                      <span className="text-xs text-muted-foreground">{k.hint}</span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </div>
            {!editing && (
              <div className="grid gap-2">
                <Label>Who uses it</Label>
                <RadioGroup value={scope} onValueChange={(v) => setScope(v as "family" | "personal")} className="grid grid-cols-2 gap-2">
                  {(["family", "personal"] as const).map((s) => (
                    <Label
                      key={s}
                      htmlFor={`group-scope-${s}`}
                      className="flex cursor-pointer items-center gap-2 rounded-md border border-hairline p-2.5 font-normal has-[[data-state=checked]]:border-primary"
                    >
                      <RadioGroupItem id={`group-scope-${s}`} value={s} />
                      <span className="text-sm">{s === "family" ? "The household" : "Only me"}</span>
                    </Label>
                  ))}
                </RadioGroup>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || pending}>
              {pending && <Spinner />} {editing ? "Save" : "Add group"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
