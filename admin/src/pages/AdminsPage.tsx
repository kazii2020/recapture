import { useEffect, useState } from "react";
import { PlusIcon, TrashIcon } from "../../../src/components/Icons";
import { OWNER_EMAIL } from "../config";
import { errorText, removeAdmin, saveAdmin, watchAdmins, type AdminEntry, type Me } from "../firebase";
import { EditIcon } from "../icons";
import { Badge, Button, dateTime, Empty, ErrorNote, Input, Modal, useConfirm } from "../ui";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AdminsPage({ me }: { me: Me }) {
  const [admins, setAdmins] = useState<AdminEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminEntry | "new" | null>(null);
  const confirm = useConfirm();

  useEffect(() => watchAdmins(setAdmins, (e) => setError(errorText(e))), []);

  const rows: AdminEntry[] = [
    { email: OWNER_EMAIL, name: me.role === "owner" ? me.name : "Owner", role: "owner" },
    ...(admins ?? [])
      .filter((a) => a.email !== OWNER_EMAIL.toLowerCase())
      .sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0)),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-slate-900 p-4">
        <div>
          <h1 className="text-lg font-semibold">Admins</h1>
          <p className="text-sm text-slate-500">
            Admins can read and reply to feedback, manage users, and add or remove other admins.
          </p>
        </div>
        <Button kind="primary" className="ml-auto" onClick={() => setEditing("new")}>
          <PlusIcon /> Add admin
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <ErrorNote text={error} />
        {admins === null ? (
          <Empty title="Loading…" />
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Email</th>
                <th className="px-3 py-2 font-medium">Role</th>
                <th className="px-3 py-2 font-medium">Added</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => {
                const isMe = a.email === me.email;
                return (
                  <tr key={a.email} className="border-t border-slate-900">
                    <td className="px-3 py-3 font-medium">
                      {a.name}
                      {isMe && <span className="ml-2 text-xs text-slate-500">(you)</span>}
                    </td>
                    <td className="px-3 py-3 text-slate-400">{a.email}</td>
                    <td className="px-3 py-3">
                      {a.role === "owner" ? <Badge tone="violet">Owner</Badge> : <Badge tone="sky">Admin</Badge>}
                    </td>
                    <td className="px-3 py-3 text-slate-400">
                      {a.role === "owner" ? "—" : `${dateTime(a.addedAt)}${a.addedBy ? ` by ${a.addedBy}` : ""}`}
                    </td>
                    <td className="px-3 py-3">
                      {a.role !== "owner" && (
                        <div className="flex justify-end gap-1">
                          <Button kind="ghost" aria-label={`Edit ${a.email}`} onClick={() => setEditing(a)}>
                            <EditIcon />
                          </Button>
                          <Button
                            kind="ghost"
                            aria-label={`Remove ${a.email}`}
                            disabled={isMe}
                            title={isMe ? "You can't remove yourself" : undefined}
                            onClick={() =>
                              confirm.ask(
                                "Remove this admin?",
                                <p>
                                  <b>{a.email}</b> will lose access to the admin portal immediately.
                                </p>,
                                "Remove",
                                () => removeAdmin(a.email),
                              )
                            }
                          >
                            <TrashIcon />
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {editing && (
        <AdminForm
          me={me}
          existing={editing === "new" ? undefined : editing}
          taken={(admins ?? []).map((a) => a.email).concat(OWNER_EMAIL.toLowerCase())}
          onClose={() => setEditing(null)}
        />
      )}
      {confirm.dialog}
    </div>
  );
}

function AdminForm({
  me,
  existing,
  taken,
  onClose,
}: {
  me: Me;
  existing?: AdminEntry;
  taken: string[];
  onClose: () => void;
}) {
  const [email, setEmail] = useState(existing?.email ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanEmail = email.trim().toLowerCase();
  const problem = !existing && taken.includes(cleanEmail) ? "This person is already an admin." : null;
  const valid = EMAIL_RE.test(cleanEmail) && name.trim().length > 0 && !problem;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await saveAdmin(me, cleanEmail, name, existing);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={existing ? "Edit admin" : "Add admin"}
      onClose={onClose}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!valid || busy} onClick={() => void save()}>
            {busy ? "Saving…" : existing ? "Save" : "Add admin"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-400">Google account email</span>
          <Input
            type="email"
            value={email}
            disabled={!!existing}
            autoFocus={!existing}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@gmail.com"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-400">Name</span>
          <Input value={name} autoFocus={!!existing} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        {!existing && (
          <p className="text-xs leading-relaxed text-slate-500">
            They sign in to this portal with this Google account. Access starts right away.
          </p>
        )}
        <ErrorNote text={problem ?? error} />
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
