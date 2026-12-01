# Stand-up of the Aurora Team: Data Migration, Demo Preparation, and Bug Solutions

**Executive Summary**
The Aurora team held a daily stand-up focused on preparing for the client presentation on Thursday. The main topics discussed were the migration of the orders table to partitioning (completed by Dmitry), the solution to the date filter reset bug upon page refresh (handled by Olga), and the setup of load testing to verify performance (led by Sergey). The participants agreed on task allocation, including anonymizing data for the stand-up, adding a second node to the testing scenario, and creating the demo page scenario. Additionally, it was noted that a new state manager implementation is scheduled for Friday.

**Key Decisions**
*   Dmitry completed the migration of the orders table to partitioning and ran queries through the staging environment; ticket PAY-118 has been opened.
*   Sergey confirmed the existence of an anonymization script that will update for the new schema and will be handed over to Dmitry before the evening.
*   Olga planned to resolve the bug regarding date filter reset upon page refresh (estimated time: 2 hours) and supply placeholders for the new menu icons.
*   A stand-up scenario for the Thursday demo has been approved: display the new order screen, quick history after Dmitry's migration, and a report on returns.
*   A task to implement the new state manager on Friday has been fixed at 15 minutes.

**Tasks**

| Responsible | Task | Deadline | Transcript Segment | Segment Timestamp |
| :--- | :--- | :--- | :--- | :--- |
| Dmitry | Indexing of the orders table and closing ticket PAY-118 | Today | [00:00:20] | [00:00:20] |
| Sergey | Load test for performance verification and anonymization script preparation | Today | [00:01:43] | [00:01:43] |
| Olga | Resolving the date filter reset bug upon page refresh, setting up icon placeholders for the new menu | Today | [00:01:43] | [00:01:43] |
| Anna | Preparing the stand-up scenario for Thursday demo (new order screen, history, return report) | Wednesday | [00:03:05] | [00:03:05] |
| Olga | Creating Friday agenda: implementation of the new state manager | Friday | [00:04:05] | [00:04:05] |
