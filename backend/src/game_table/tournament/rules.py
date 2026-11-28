"""Versioned tournament format, separate from the domino game settings."""
from dataclasses import dataclass

@dataclass(frozen=True)
class TournamentRules:
    qualification_rounds: int = 6
    qualification_hands: int = 3
    semifinal_best_of: int = 3
    semifinal_target: int = 100
    final_best_of: int = 3
    final_target: int = 200

    def __post_init__(self):
        for name, value in vars(self).items():
            if type(value) is not int or value <= 0:
                raise ValueError(f'{name} must be a positive integer.')
        if self.semifinal_best_of % 2 != 1 or self.final_best_of % 2 != 1:
            raise ValueError('Series length must be odd.')
