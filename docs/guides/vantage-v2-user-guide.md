# Vantage V2 user guide

Open **Vantage** from your workspace tools. A Vantage brief gathers evidence for a week. A task plan turns the brief into work that you can review, assign and approve.

## Set goals, agents and sources

1. Open **Context**, then expand **Settings**. Enter your long-term goals and select the agents you want available for plans. Choose **Save goals and agents**.
2. Under **My topics**, add the decisions you follow. Give each topic a clear question and add relevant documents to its watch list.
3. In the company context, choose **Company Architecture** and any other required documents. These sources need to be readable by workspace members. Ask a workspace administrator to update this section if you have view-only access.
4. Add **Personal starred documents** for evidence you want your briefs to consider. Your stars follow your own document access.

![Vantage Context showing company and personal source settings](../engineering/assets/vantage-v2-slice-20261128/en-settings.png)

## Generate and read a brief

Open **This week**, select the week and choose **Generate review**. Open the resulting brief and scan its key figures, decisions and open questions. Select a source chip to see the cited text and the document version used for that brief. Use **Regenerate** when you want another review of the selected week.

![An admitted Vantage brief with cited findings](../engineering/assets/vantage-v2-slice-20261128/en-brief.png)

## Create, edit and approve a plan

1. In **Plan and progress**, choose **Create task plan** from an admitted brief.
2. Check each task's title, description, priority, assignee and acceptance criterion. Keep decisions, messages and changes to external systems assigned to yourself. Assign analysis, comparisons and drafting to a selected agent.
3. Choose **Save task** after each edit. Remove proposals you want to leave out.
4. Choose **Approve whole plan** after reviewing the saved tasks. If you edit a previously approved plan, review and approve the new version before agents run its changed work.

![Draft plan with proposed and prior-week work](../engineering/assets/vantage-v2-slice-20261128/phase-1-en.png)

## Invoke an agent and answer questions

A heartbeat is an agent check-in. It can follow approval, reassignment, a scheduled queue check, a manual invoke or an answer you send. The agent works through approved ready tasks in priority order, with older source weeks first within the same priority. Each heartbeat handles up to three claims.

In **Context → Settings**, select **Invoke agent** to check that agent's queue now. The agent card shows the last heartbeat, current task, queue and recent outcomes. In the plan, use **Run** when you want to start a specific eligible task.

![Agent heartbeat status, queue and Invoke agent control](../engineering/assets/vantage-v2-slice-20261128/guide-agents-en.png)

If a task shows **Waiting for input**, read the question, enter your answer and choose **Answer and resume**. The task returns to the queue and wakes the same agent. Each task can ask once. The answer gives the agent context for its draft, and citations still point to the frozen sources.

![A paused task with the owner's answer field](../engineering/assets/vantage-v2-slice-20261128/guide-question-en.png)

## Review results and complete your work

Open a task marked **Awaiting review**. Read its result, open the cited sources and check the acceptance criterion. Choose **Accept result** when the work meets it, or **Request rework** when the draft needs another pass. For work assigned to you, add a completion note when you finish.

![A task result with cited findings and open questions](../engineering/assets/vantage-v2-slice-20261128/en-result.png)

## Bring unfinished tasks forward

Review **Unfinished work from previous weeks** in the draft plan. The source week appears on each task. Expand **Carryover details** if you need the brief or task ID. Choose **Include in this plan** to select a task. Approving the plan moves the same task into it and ends its previous attempt.

If a proposal may overlap with a carried task, compare the two descriptions. Keep the work you want by removing the proposal or using **Remove from this plan** on the carryover.

## Handle a failed run

- **Brief failed.** Read the stage and reason on **This week**. Check that the required sources still open in **Context**. Follow the retry action shown. A failed replacement leaves the previous admitted brief available.
- **Task failed or was blocked.** Open the task and read the reason and latest attempt. Check the assignment, current approval and source access. Refresh the plan before retrying if the UI asks you to refresh. Use **Run** when it is available.
- **A question is pending.** Answer it from the task card to resume work. If a recurring failure needs help, give your workspace administrator the week, stage and displayed error code.
