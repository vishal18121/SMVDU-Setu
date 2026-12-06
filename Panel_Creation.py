def assign_internship_panels(student_entry_numbers, professor_ids, profs_per_panel):
    """
    Algorithm for Internship Panel Creation.

    Inputs:
        student_entry_numbers: List of student entry numbers
        professor_ids: List of selected professor IDs
        profs_per_panel: Target professors per panel

    Output:
        Panel-wise allocation of professors and students
    """

    # STEP 1: Validate inputs
    num_students = len(student_entry_numbers)
    num_professors = len(professor_ids)

    if num_professors == 0:
        return {"error": "Select at least one professor."}

    if profs_per_panel < 1:
        return {"error": "Professors per panel must be at least 1."}

    if num_professors < profs_per_panel:
        return {"error": "Not enough professors to create panels."}

    # STEP 2: Calculate the number of panels
    num_panels = num_professors // profs_per_panel

    # STEP 3: Initialize empty panels
    panels = {
        i + 1: {"professors": [], "students": []}
        for i in range(num_panels)
    }

    # STEP 4: Distribute professors across panels
    professor_index = 0

    # Assign the target number of professors to each panel
    for panel_number in panels:
        for _ in range(profs_per_panel):
            panels[panel_number]["professors"].append(
                professor_ids[professor_index]
            )
            professor_index += 1

    # Distribute any remaining professors across panels
    leftover_professors = (
        num_professors - (num_panels * profs_per_panel)
    )

    for i in range(leftover_professors):
        panels[i + 1]["professors"].append(
            professor_ids[professor_index]
        )
        professor_index += 1

    # STEP 5: Assign students using Round-Robin
    current_panel = 1

    for student_entry_number in student_entry_numbers:
        panels[current_panel]["students"].append(student_entry_number)

        current_panel += 1

        # Restart from Panel 1 after the last panel
        if current_panel > num_panels:
            current_panel = 1

    # STEP 6: Return the final panel allocation
    return panels