from typing import Literal

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.database import utcnow
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager
from app.models import Lead, Task, User
from app.schemas import TaskCreate, TaskOut, TaskUpdate
from app.services import day_bounds, org_tz, task_out

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


def _get_task(db, user: User, task_id: int) -> Task:
    t = db.get(Task, task_id)
    if not t or t.org_id != user.org_id or (not is_manager(user) and t.assignee_id != user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    return t


@router.get("", response_model=list[TaskOut])
def list_tasks(
    db: DB,
    user: CurrentUser,
    scope: Literal["overdue", "today", "upcoming", "done", "open"] = "open",
    assignee_id: int | None = None,
):
    q = select(Task).where(Task.org_id == user.org_id).options(selectinload(Task.lead), selectinload(Task.assignee))
    if not is_manager(user):
        q = q.where(Task.assignee_id == user.id)
    elif assignee_id is not None:
        q = q.where(Task.assignee_id == assignee_id)

    start, end = day_bounds(org_tz(user.org.timezone))
    now = utcnow()
    if scope == "done":
        q = q.where(Task.done.is_(True)).order_by(Task.done_at.desc()).limit(100)
    else:
        q = q.where(Task.done.is_(False))
        if scope == "overdue":
            q = q.where(Task.due_at < now)
        elif scope == "today":
            q = q.where(Task.due_at >= now, Task.due_at < end)
        elif scope == "upcoming":
            q = q.where(Task.due_at >= end)
        q = q.order_by(Task.due_at.asc()).limit(500)
    return [task_out(t) for t in db.scalars(q)]


@router.post("", response_model=TaskOut, status_code=201)
def create_task(body: TaskCreate, db: DB, user: CurrentUser):
    assignee_id = body.assignee_id or user.id
    if assignee_id != user.id:
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Reps can only create tasks for themselves")
        a = db.get(User, assignee_id)
        if not a or a.org_id != user.org_id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid assignee")
    if body.lead_id:
        get_lead_or_404(db, user, body.lead_id)
    t = Task(org_id=user.org_id, lead_id=body.lead_id, assignee_id=assignee_id, title=body.title, due_at=body.due_at)
    db.add(t)
    db.commit()
    db.refresh(t)
    return task_out(t)


@router.patch("/{task_id}", response_model=TaskOut)
def update_task(task_id: int, body: TaskUpdate, db: DB, user: CurrentUser):
    t = _get_task(db, user, task_id)
    data = body.model_dump(exclude_unset=True)
    if "title" in data and data["title"]:
        t.title = data["title"]
    if "due_at" in data and data["due_at"]:
        t.due_at = data["due_at"]
        if t.lead_id and t.title.startswith("Follow-up"):
            lead = db.get(Lead, t.lead_id)
            if lead:
                lead.next_followup_at = t.due_at
    if "done" in data and data["done"] is not None:
        t.done = data["done"]
        t.done_at = utcnow() if t.done else None
        if t.done and t.lead_id:
            lead = db.get(Lead, t.lead_id)
            if lead and lead.next_followup_at == t.due_at:
                lead.next_followup_at = None
    db.commit()
    db.refresh(t)
    return task_out(t)


@router.delete("/{task_id}", status_code=204)
def delete_task(task_id: int, db: DB, user: CurrentUser):
    t = _get_task(db, user, task_id)
    db.delete(t)
    db.commit()
